import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  coordinatorToolName,
  MAIA_PROTOCOL_VERSION,
  NODE_API_COORDINATOR_PRINCIPAL,
  NODE_API_MCP_PATH,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_PAIRING_SCHEME,
  NODE_API_PRINCIPAL_HEADER,
  NODE_API_SCHEMA_VERSION,
  NODE_API_SESSION_CREDENTIAL_SCHEME,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_ROLE_OPERATIONS,
  type SessionRole,
  workerToolDefinitions,
} from "@maiaos/protocol";
import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaFeatureOperationDescriptor,
} from "@maiaos/protocol/feature-registry";
import { Effect, Logger, type Scope, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { resolvePairedPersonContext } from "../../invocation-context/index.js";
import {
  makePairingDatabaseOperations,
  resolvePairedCredential,
} from "../../pairing/index.js";
import { makePrincipalDatabaseOperations } from "../../principal/index.js";
import {
  makeSessionStreamDatabaseOperations,
  makeSessionStreamHub,
} from "../../session/stream/index.js";
import { makeObservationCommitSignal } from "../../storage/journal/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import { freePort } from "../../testing/processes/index.js";
import { makeNodeRuntimeError } from "../errors/index.js";

import { NodeApiServer } from "./index.js";
import { makeBotMcp } from "./mcp/index.js";
import {
  localNodeErrorResponse,
  makePairingCredentialRequestExecutor,
  makeSessionCredentialRequestExecutor,
} from "./request/index.js";
import {
  nextClose,
  openWebSocket,
  subscribe,
  token,
} from "./testing/observation-socket.js";
import {
  operationInputs,
  type OperationRequest,
  requestEnvelope,
} from "./testing/operation-input.js";
import { input, response } from "./testing/server-fixture.js";
import { ATTACHED_SESSION, nextEvent } from "./testing/session-attach.js";

// AUTH (P1-32): the authorization matrix of every door a principal other than
// the person at the Node's terminal comes through, against every operation the
// protocol registry describes. Each cell and its expected answer come from the
// operation's descriptor (`projections`, `policy`), or for a Session from the
// role list the protocol keeps, so a new operation gets its cells and nobody
// removes one cell alone. The listeners are the Node API server's own,
// loopback and private-network, with its real credential, bot and pairing
// doors over an in-memory store. Behind every door sits a recorder in place of
// the Node's handlers: a refused cell reached none, so it wrote no receipt,
// event or state; an admitted cell reached its own operation and no other,
// which never runs.

const OPERATOR = "actor_local_user";
const REACH_ADDRESS = "127.0.0.2";
const MCP_REVISION = "2026-07-28";
const MCP_META = Object.fromEntries([
  ["io.modelcontextprotocol/clientCapabilities", {}],
  ["io.modelcontextprotocol/protocolVersion", MCP_REVISION],
]);

/** What a door did with one operation: ran it, stored it as a proposal for a person, or refused it. */
type Outcome = "admitted" | "proposed" | "refused";
type Operation = MaiaFeatureOperationDescriptor;

/** A Session's credential for each role: 32 bytes, the first naming the role. */
const SESSION_CREDENTIALS: Readonly<Record<SessionRole, string>> = {
  orchestrator: Buffer.alloc(32, 2).toString("base64url"),
  worker: Buffer.alloc(32, 1).toString("base64url"),
};

const isBotRead = ({ policy, projections: { coordinator } }: Operation) =>
  coordinator !== false && coordinator.readOnly && policy.risk === "read";

/** A bot of `role` runs the reads among the coordinator tools; an operator proposes every other tool (B3, B4). */
const botExpectation =
  (role: "operator" | "reader") =>
  (operation: Operation): Outcome => {
    if (operation.projections.coordinator === false) return "refused";
    if (isBotRead(operation)) return "admitted";
    return role === "operator" ? "proposed" : "refused";
  };

const admittedWhen = (admitted: boolean): Outcome =>
  admitted ? "admitted" : "refused";

const sessionExpectation = (role: SessionRole) => (operation: Operation) =>
  admittedWhen(
    (SESSION_ROLE_OPERATIONS[role] as readonly string[]).includes(
      operation.method,
    ),
  );

/** The operations that reached a handler, and those a bot's proposal stored for a person. */
type Recorder = { readonly proposed: string[]; readonly reached: string[] };

const recordAndRefuse = (recorded: string[], method: string) =>
  Effect.suspend(() => {
    recorded.push(method);
    return Effect.fail(
      makeNodeRuntimeError("resource_not_found", "The matrix handler."),
    );
  });

const mint = () => {
  let counter = 0;
  return {
    id: () => `principal_${String((counter += 1))}`,
    secret: () => Buffer.alloc(32, (counter += 1) + 16).toString("base64url"),
  };
};

/** One Node API server with every door, a bot and a paired client of each role, and the recorder behind them. */
const startDoors = Effect.gen(function* () {
  const database = makeSessionTestDatabase();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      database.close();
    }),
  );
  const recorder: Recorder = { proposed: [], reached: [] };
  const principals = makePrincipalDatabaseOperations(
    database,
    yield* Semaphore.make(1),
    mint(),
  );
  const pairings = makePairingDatabaseOperations(
    database,
    yield* Semaphore.make(1),
    mint(),
  );
  const mcp = yield* makeBotMcp({
    delegate: (request) =>
      Effect.sync(() => {
        recorder.reached.push(request.payload.method);
        return { response: response(request.messageId), stop: false };
      }),
    propose: ({ operation }) => recordAndRefuse(recorder.proposed, operation),
    resolve: principals.resolveBotToken,
    version: "0.0.0",
  });
  const roles = new Map(
    (["worker", "orchestrator"] as const).map((role) => [
      SESSION_CREDENTIALS[role],
      role,
    ]),
  );
  const serverInput = {
    ...input(),
    executePairingRequest: makePairingCredentialRequestExecutor({
      delegate: (request) =>
        recordAndRefuse(recorder.reached, request.payload.method),
      person: resolvePairedPersonContext("Ada"),
      redeem: pairings.redeemPairing,
      resolve: pairings.resolvePairingSecret,
    }),
    executeRequest: (request: {
      readonly messageId: string;
      readonly payload: { readonly method: string };
    }) =>
      Effect.sync(() => {
        recorder.reached.push(request.payload.method);
        return {
          response: localNodeErrorResponse(
            makeNodeRuntimeError("resource_not_found", "The matrix handler."),
            request.messageId,
          ),
          stop: false,
        };
      }),
    executeSessionRequest: makeSessionCredentialRequestExecutor({
      execute: (_principal, request) =>
        recordAndRefuse(recorder.reached, request.method),
      resolve: (credential) => {
        const role = roles.get(Buffer.from(credential).toString("base64url"));
        return role === undefined
          ? Effect.fail(
              makeNodeRuntimeError("authentication_failed", "Unknown."),
            )
          : Effect.succeed({ role });
      },
      status: () =>
        Effect.suspend(() => {
          recorder.reached.push("node.status");
          return Effect.die("The matrix records the status read.");
        }),
    }),
    guardCoordinatedSession: () => Effect.void,
    mcp,
    respondAsCoordinator: () =>
      recordAndRefuse(recorder.reached, "approval.respond"),
  };
  const service = yield* NodeApiServer;
  const loopback = yield* service.acquire(serverInput);
  const reach = yield* service.acquireReach(serverInput, {
    address: REACH_ADDRESS,
    port: yield* Effect.promise(() => freePort(REACH_ADDRESS)),
  });
  const bot = (role: "operator" | "reader") =>
    Effect.gen(function* () {
      const shown = yield* principals.previewPrincipal(OPERATOR, {
        change: { kind: "create", name: `matrix-${role}`, role },
        commandId: `command_add_${role}`,
      });
      return (yield* principals.confirmPrincipal(OPERATOR, shown)).token ?? "";
    });
  const paired = (role: "operator" | "reader") =>
    Effect.gen(function* () {
      const shown = yield* pairings.previewPairing(OPERATOR, {
        change: { kind: "create", role },
        commandId: `command_pair_${role}`,
      });
      const { pairingId } = yield* pairings.confirmPairing(OPERATOR, shown);
      const redeemed = yield* pairings.redeemPairing({
        clientId: `matrix-${role}`,
        commandId: `command_redeem_${role}`,
        pairingId,
      });
      return redeemed.credential ?? "";
    });
  return {
    bots: { operator: yield* bot("operator"), reader: yield* bot("reader") },
    loopback: loopback.origin,
    paired: {
      operator: yield* paired("operator"),
      reader: yield* paired("reader"),
    },
    reach: reach.origin,
    recorder,
  };
});

type Doors = Effect.Success<typeof startDoors>;

/** The error code of a Node API answer, or `ok`. */
const answerCode = (body: unknown) => {
  const payload = (
    body as {
      readonly payload?: {
        readonly error?: { readonly code?: string };
        readonly ok?: boolean;
      };
    }
  ).payload;
  return payload?.ok === true ? "ok" : (payload?.error?.code ?? "no answer");
};

/** One operation through the Node API's operation route with the door's headers. */
const operationCall =
  (origin: string, headers: readonly [string, string][]) =>
  (request: OperationRequest, messageId: string) =>
    Effect.tryPromise(async (signal) => {
      const answer = await fetch(`${origin}${NODE_API_OPERATION_PATH}`, {
        body: JSON.stringify(requestEnvelope(messageId, request)),
        headers: new Headers([
          ["content-type", "application/json"],
          ...headers,
        ]),
        method: "POST",
        signal,
      });
      return answerCode(await answer.json());
    });

/** One tool call to `/mcp` with a bot's token: the JSON-RPC error message, or `tool answered`. */
const toolCall =
  (origin: string, bearer: string) => (request: OperationRequest) =>
    Effect.tryPromise(async (signal) => {
      const name = coordinatorToolName(request.method);
      const answer = await fetch(`${origin}${NODE_API_MCP_PATH}`, {
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { _meta: MCP_META, arguments: request.parameters, name },
        }),
        headers: new Headers([
          ["accept", "application/json, text/event-stream"],
          ["authorization", `Bearer ${bearer}`],
          ["content-type", "application/json"],
          ["mcp-method", "tools/call"],
          ["mcp-name", name],
          ["mcp-protocol-version", MCP_REVISION],
        ]),
        method: "POST",
        signal,
      });
      const body = (await answer.json()) as { readonly error?: unknown };
      return body.error === undefined ? "tool answered" : "no such tool";
    });

const listedTools = (origin: string, bearer: string) =>
  Effect.tryPromise(async (signal) => {
    const answer = await fetch(`${origin}${NODE_API_MCP_PATH}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/list",
        params: { _meta: MCP_META },
      }),
      headers: new Headers([
        ["accept", "application/json, text/event-stream"],
        ["authorization", `Bearer ${bearer}`],
        ["content-type", "application/json"],
        ["mcp-method", "tools/list"],
        ["mcp-protocol-version", MCP_REVISION],
      ]),
      method: "POST",
      signal,
    });
    const body = (await answer.json()) as {
      readonly result: { readonly tools: readonly { readonly name: string }[] };
    };
    return body.result.tools.map(({ name }) => name);
  });

/**
 * One door: the cells it holds, what the registry says each answers, and how
 * one request goes through it. `refusal` is the answer that refuses by name.
 */
type Door = {
  readonly cells: readonly Operation[];
  readonly expected: (operation: Operation) => Outcome;
  readonly name: string;
  readonly refusal: string;
  readonly send: (
    request: OperationRequest,
    messageId: string,
  ) => Effect.Effect<string, unknown>;
};

const doorsOf = (doors: Doors): readonly Door[] => {
  const http = ({
    expected,
    headers,
    name,
    origin,
  }: {
    readonly expected: Door["expected"];
    readonly headers: readonly [string, string][];
    readonly name: string;
    readonly origin: string;
  }): Door => ({
    cells: MAIA_FEATURE_OPERATIONS,
    expected,
    name,
    refusal: SESSION_ROLE_DENIED_ERROR_CODE,
    send: operationCall(origin, headers),
  });
  const session = (role: SessionRole) =>
    http({
      expected: sessionExpectation(role),
      headers: [
        [
          "authorization",
          `${NODE_API_SESSION_CREDENTIAL_SCHEME} ${SESSION_CREDENTIALS[role]}`,
        ],
      ],
      name: `${role} Session`,
      origin: doors.loopback,
    });
  // A paired client comes over the private network, which refuses what loopback alone serves.
  // A reader holds the paired reads but an `operatorOnly` one (`project.discover`).
  const pairedClient = (role: "operator" | "reader") =>
    http({
      expected: ({ policy, projections }) =>
        admittedWhen(
          projections.paired &&
            projections.loopbackOnly !== true &&
            (role === "operator" ||
              (policy.risk === "read" && projections.operatorOnly !== true)),
        ),
      headers: [
        ["authorization", `${NODE_API_PAIRING_SCHEME} ${doors.paired[role]}`],
      ],
      name: `paired ${role}`,
      origin: doors.reach,
    });
  const bot = (role: "operator" | "reader"): Door => ({
    cells: MAIA_FEATURE_OPERATIONS,
    expected: botExpectation(role),
    name: `${role} bot`,
    refusal: "no such tool",
    send: toolCall(doors.loopback, doors.bots[role]),
  });
  return [
    bot("reader"),
    bot("operator"),
    session("worker"),
    session("orchestrator"),
    http({
      expected: ({ projections }) =>
        admittedWhen(projections.coordinator !== false),
      headers: [
        ["authorization", `Bearer ${token}`],
        [NODE_API_PRINCIPAL_HEADER, NODE_API_COORDINATOR_PRINCIPAL],
      ],
      name: "coordinator",
      origin: doors.loopback,
    }),
    pairedClient("reader"),
    pairedClient("operator"),
    http({
      expected: ({ projections }) =>
        admittedWhen(projections.loopbackOnly !== true),
      headers: [["authorization", `Bearer ${token}`]],
      name: "private-network listener",
      origin: doors.reach,
    }),
    {
      // No bot confirms anything, whatever a descriptor exposes (B4).
      cells: MAIA_FEATURE_OPERATIONS.filter(({ method }) =>
        method.endsWith(".confirm"),
      ),
      expected: () => "refused",
      name: "bot confirming",
      refusal: "no such tool",
      send: toolCall(doors.loopback, doors.bots.operator),
    },
  ];
};

/** What the door did: the operation reached its handler, a bot's proposal stored it, or the door refused it by name. */
const observed = (
  door: Door,
  { answer, method }: { readonly answer: string; readonly method: string },
  { proposed, reached }: Recorder,
): string => {
  if (
    proposed.length === 1 &&
    proposed[0] === method &&
    !reached.includes(method)
  )
    return "proposed";
  if (proposed.length === 0 && reached.length === 0 && answer === door.refusal)
    return "refused";
  if (proposed.length === 0 && reached.length === 1 && reached[0] === method)
    return "admitted";
  // A paired client's `context.show` names its person without a handler.
  if (proposed.length === 0 && reached.length === 0 && answer === "ok")
    return "admitted";
  return `${answer}, reached [${reached.join(", ")}], proposed [${proposed.join(", ")}]`;
};

const runCells = (
  doors: Doors,
  inputs: ReadonlyMap<string, OperationRequest>,
) =>
  Effect.forEach(doorsOf(doors), (door) =>
    Effect.forEach(door.cells, (operation, index) =>
      Effect.gen(function* () {
        doors.recorder.proposed.length = 0;
        doors.recorder.reached.length = 0;
        const request = inputs.get(operation.method) ?? {
          method: operation.method,
          parameters: {},
        };
        // A socket the door closes without an answer counts as no answer.
        const answer = yield* door
          .send(request, `request_matrix_${String(index)}`)
          .pipe(Effect.orElseSucceed(() => "no answer"));
        return {
          actual: observed(
            door,
            { answer, method: operation.method },
            doors.recorder,
          ),
          door: door.name,
          expected: door.expected(operation),
          method: operation.method,
        };
      }),
    ),
  ).pipe(Effect.map((cells) => cells.flat()));

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, NodeApiServer | Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(effect).pipe(
      Effect.provide(NodeApiServer.layer),
      Effect.provide(Logger.layer([])),
    ),
  );

describe.skipIf(process.platform !== "linux")(
  "the authorization matrix generated from the protocol registry (AUTH)",
  () => {
    it("sends every registry operation an input its request schema accepts", () => {
      const { inputs, stalePatches, unparsed } = operationInputs();
      expect({ stalePatches, unparsed }).toEqual({
        stalePatches: [],
        unparsed: [],
      });
      expect([...inputs.keys()].toSorted()).toEqual(
        MAIA_FEATURE_OPERATIONS.map(({ method }) => method).toSorted(),
      );
    });

    it("keeps each Session role's list, and the tools a Session lists, to registry operations", () => {
      const registered = new Set<string>(
        MAIA_FEATURE_OPERATIONS.map(({ method }) => method),
      );
      (["worker", "orchestrator"] as const).forEach((role) => {
        const listed = SESSION_ROLE_OPERATIONS[role];
        expect(listed.filter((method) => !registered.has(method))).toEqual([]);
        expect(
          workerToolDefinitions(role).map(({ operation }) => operation),
        ).toEqual(listed);
      });
      expect(
        SESSION_ROLE_OPERATIONS.worker.filter(
          (method) => !SESSION_ROLE_OPERATIONS.orchestrator.includes(method),
        ),
      ).toEqual([]);
    });

    it(
      "answers every door and operation as the registry says, and a bot lists exactly the tools it may call",
      () =>
        run(
          Effect.gen(function* () {
            const doors = yield* startDoors;
            const { inputs } = operationInputs();
            const cells = yield* runCells(doors, inputs);
            // Each door named here holds one cell per registry operation, and
            // the bot-confirming door one per `*.confirm` operation.
            const confirms = MAIA_FEATURE_OPERATIONS.filter(({ method }) =>
              method.endsWith(".confirm"),
            ).length;
            expect(confirms).toBeGreaterThan(0);
            expect(
              doorsOf(doors).map(({ cells: held, name }) => [
                name,
                held.length,
              ]),
            ).toEqual([
              ...[
                "reader bot",
                "operator bot",
                "worker Session",
                "orchestrator Session",
                "coordinator",
                "paired reader",
                "paired operator",
                "private-network listener",
              ].map((name) => [name, MAIA_FEATURE_OPERATIONS.length]),
              ["bot confirming", confirms],
            ]);
            expect(cells).toHaveLength(
              8 * MAIA_FEATURE_OPERATIONS.length + confirms,
            );
            expect(
              cells
                .filter(({ actual, expected }) => actual !== expected)
                .map(
                  ({ actual, door, expected, method }) =>
                    `${door} ${method}: expected ${expected}, got ${actual}`,
                ),
            ).toEqual([]);
            yield* Effect.forEach(["reader", "operator"] as const, (role) =>
              Effect.map(
                listedTools(doors.loopback, doors.bots[role]),
                (tools) => {
                  expect(tools.toSorted()).toEqual(
                    MAIA_FEATURE_OPERATIONS.filter(
                      (operation) =>
                        botExpectation(role)(operation) !== "refused",
                    )
                      .map(({ method }) => coordinatorToolName(method))
                      .toSorted(),
                  );
                },
              ),
            );
          }),
        ),
      120_000,
    );
  },
);

const openPairedSocket = (origin: string, secret: string) =>
  Effect.callback<NodeWS.WebSocket, { readonly status: number }>((resume) => {
    const socket = new NodeWS.WebSocket(
      `${origin.replace(/^http:/u, "ws:")}${NODE_API_OBSERVATION_PATH}`,
      NODE_API_WEBSOCKET_PROTOCOL,
      { headers: { authorization: `${NODE_API_PAIRING_SCHEME} ${secret}` } },
    );
    socket.once("open", () => {
      resume(Effect.succeed(socket));
    });
    socket.once("unexpected-response", (_request, reply) => {
      resume(Effect.fail({ status: reply.statusCode ?? 0 }));
      socket.terminate();
    });
    socket.once("error", () => {
      resume(Effect.fail({ status: 0 }));
    });
  });

const openPairedStream = (
  origin: string,
  credential: string,
  mode: "attach" | { readonly observeToken?: string },
) =>
  Effect.gen(function* () {
    const socket = yield* openPairedSocket(origin, credential);
    const event = nextEvent(socket);
    if (mode === "attach") {
      socket.send(
        JSON.stringify({
          authentication: { scheme: "maia.node.bearer/v1", token: credential },
          kind: "subscribe",
          messageId: "attach_paired_upgrade",
          operationId: "session.attach",
          parameters: { sessionId: ATTACHED_SESSION },
          protocolVersion: MAIA_PROTOCOL_VERSION,
          schemaVersion: NODE_API_SCHEMA_VERSION,
        }),
      );
    } else {
      subscribe(socket, { credential: mode.observeToken ?? credential });
    }
    return { event: yield* Effect.promise(() => event), socket };
  });

const makeAttachStore = (
  database: ReturnType<typeof makeSessionTestDatabase>,
) =>
  Effect.gen(function* () {
    database
      .prepare(
        `INSERT INTO sessions(
          session_id, workspace_id, workspace_revision, runtime, profile,
          state, revision, created_at, updated_at
        ) VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
      )
      .run(ATTACHED_SESSION, sessionTestRecordedAt, sessionTestRecordedAt);
    const store = makeSessionStreamDatabaseOperations(
      database,
      yield* Semaphore.make(1),
    );
    const hub = yield* makeSessionStreamHub({
      epoch: "instance_paired_upgrade",
      store,
    });
    return { hub, sessionExists: store.sessionStreamSessionExists };
  });

const startPairedUpgradeFixture = Effect.gen(function* () {
  const database = makeSessionTestDatabase();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      database.close();
    }),
  );
  const pairings = makePairingDatabaseOperations(
    database,
    yield* Semaphore.make(1),
    mint(),
  );
  const base = input();
  const serverInput = {
    ...base,
    attach: yield* makeAttachStore(database),
    database: {
      ...base.database,
      observationCommits: yield* makeObservationCommitSignal(database),
    },
    resolvePairedCredential: resolvePairedCredential(pairings),
  };
  const service = yield* NodeApiServer;
  const reach = yield* service.acquireReach(serverInput, {
    address: REACH_ADDRESS,
    port: yield* Effect.promise(() => freePort(REACH_ADDRESS)),
  });
  return { pairings, reach: reach.origin };
});

const redeemPairedRole = (
  pairings: ReturnType<typeof makePairingDatabaseOperations>,
  commandId: string,
  role: "operator" | "reader",
) =>
  Effect.gen(function* () {
    const shown = yield* pairings.previewPairing(OPERATOR, {
      change: { kind: "create", role },
      commandId,
    });
    const { pairingId } = yield* pairings.confirmPairing(OPERATOR, shown);
    const redeemed = yield* pairings.redeemPairing({
      clientId: `client_${commandId}`,
      commandId: `${commandId}_redeem`,
      pairingId,
    });
    return { credential: redeemed.credential ?? "", pairingId };
  });

const revokePairing = (
  pairings: ReturnType<typeof makePairingDatabaseOperations>,
  pairingId: string,
) =>
  Effect.gen(function* () {
    const shown = yield* pairings.previewPairing(OPERATOR, {
      change: { kind: "revoke", pairingId },
      commandId: `revoke_${pairingId}`,
    });
    yield* pairings.confirmPairing(OPERATOR, shown);
  });

describe("paired Maia-Pairing observation upgrades", () => {
  it("authenticates HTTP upgrades, binds subscribe tokens, enforces roles and shares reach handshake permits", () =>
    run(
      Effect.gen(function* () {
        const { pairings, reach } = yield* startPairedUpgradeFixture;
        const shownCode = yield* pairings.previewPairing(OPERATOR, {
          change: { kind: "create", role: "operator" },
          commandId: "cmd_ws_code",
        });
        const unredeemed = yield* pairings.confirmPairing(OPERATOR, shownCode);
        expect(
          (yield* Effect.flip(openPairedSocket(reach, unredeemed.code ?? "")))
            .status,
        ).toBe(401);

        const reader = yield* redeemPairedRole(pairings, "cmd_read", "reader");
        const op = yield* redeemPairedRole(pairings, "cmd_op", "operator");
        const mismatch = yield* openPairedStream(reach, reader.credential, {
          observeToken: op.credential,
        });
        expect(mismatch.event).toEqual({
          close: NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
        });
        const readerObs = yield* openPairedStream(reach, reader.credential, {});
        expect(readerObs.event).toEqual({ frame: "snapshot" });
        readerObs.socket.close(1000, "done");
        expect(
          (yield* openPairedStream(reach, reader.credential, "attach")).event,
        ).toEqual({ close: NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked });

        const held = yield* Effect.forEach([1, 2, 3, 4], () =>
          Effect.promise(() => openWebSocket(reach)),
        );
        expect(
          (yield* Effect.flip(openPairedSocket(reach, op.credential))).status,
        ).toBe(400);
        held.forEach((pending) => {
          pending.close(1000, "done");
        });
      }),
    ));

  it("closes paired operator observation and attach streams with 4403 on revocation", () =>
    run(
      Effect.gen(function* () {
        const { pairings, reach } = yield* startPairedUpgradeFixture;
        const op = yield* redeemPairedRole(pairings, "cmd_live_op", "operator");
        const attached = yield* openPairedStream(
          reach,
          op.credential,
          "attach",
        );
        expect(attached.event).toEqual({ frame: "attached" });
        const stream = yield* openPairedStream(reach, op.credential, {});
        expect(stream.event).toEqual({ frame: "snapshot" });
        const closedAttach = nextClose(attached.socket);
        const closedStream = nextClose(stream.socket);
        yield* revokePairing(pairings, op.pairingId);
        const closed = yield* Effect.all([
          Effect.promise(() => closedAttach),
          Effect.promise(() => closedStream),
        ]);
        const revoked = NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked;
        expect(closed.map((c) => c.code)).toEqual([revoked, revoked]);
        expect(
          (yield* Effect.flip(openPairedSocket(reach, op.credential))).status,
        ).toBe(401);
      }),
    ));
});
