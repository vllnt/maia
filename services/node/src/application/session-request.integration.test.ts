import { randomBytes } from "node:crypto";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import {
  COORDINATOR_TOOL_OPERATIONS,
  DEFAULT_SESSION_GUARD_LIMITS,
  localNodeResponseEnvelopeSchema,
  type SessionRole,
  workerToolDefinitions,
} from "@maiaos/protocol";
import { MaiaClientError } from "@maiaos/sdk";
import { connectSessionNodeApiEffect } from "@maiaos/sdk/node/effect";
import { FileSystem } from "effect";
import { Crypto, Effect, Fiber } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import type { Scope } from "effect/Scope";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { coordinatorResponder } from "../approval/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { NodeApiServer } from "../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../runtime/node-api/request/index.js";
import { digestSessionCredential } from "../session-credential/index.js";
import { insertSessionLineage } from "../session-guard/index.js";
import { seedTestAgent } from "../testing/agent.js";
import { startCoordinatorMcp } from "../testing/coordinator-mcp.js";
import { seedSessionTestWorkspace } from "../testing/database.js";

import {
  BOARD_OPERATOR,
  claimantSessionOf,
  claimAsWorker,
  createBoardTask,
  errorOf,
  launchedWorker,
  rootAuthorOf,
  workerWithTask,
} from "./testing/board-session.js";
import {
  CODING_WORKTREE,
  count,
  driver,
  launched,
  setGuards,
} from "./testing/orchestrator.js";
import { sessionPrincipalFixture } from "./testing/session-principal.js";

const operatorToken = randomBytes(32).toString("base64url");

const fixedCrypto = Crypto.make({
  digest: (_algorithm, data) => Effect.succeed(data),
  randomBytes: (size) => new Uint8Array(size).fill(171),
});

const serve = Effect.gen(function* () {
  const fixture = yield* sessionPrincipalFixture;
  const server = yield* NodeApiServer;
  const resource = yield* server.acquire({
    cursorSigningKey: randomBytes(32),
    database: fixture.database,
    executeRequest: makeLocalNodeRequestExecutor({
      executeControlRequest: (request) => fixture.operator(request),
      localCredential: operatorToken,
      status: () => Effect.die("The operator path is not under test."),
    }),
    executeSessionRequest: fixture.sessionExecutor,
    instanceId: "instance_s18_http",
    localCredential: operatorToken,
    requestForce: Effect.void,
    requestStop: Effect.void,
  });
  return { fixture, origin: resource.origin };
}).pipe(Effect.provide(NodeApiServer.layer));

const contextShow = { method: "context.show", parameters: {} } as const;

/** A person sets a secret from the CLI; a Session or a coordinator never does. */
const secretSetting = [
  { method: "secret.set.preview", parameters: { name: "deploy_key" } },
  {
    method: "secret.set.confirm",
    parameters: {
      commandId: "command_secret",
      expectedRevision: "0",
      expiresAt: "2026-11-24T10:05:00.000Z",
      inputDigest: `sha256:${"a".repeat(64)}`,
      name: "deploy_key",
      secretValue: "fake-value-not-real",
    },
  },
];

/** The HTTP status the Node answers a raw operation request with. */
const post = (
  origin: string,
  headers: readonly (readonly [string, string])[],
  payload: unknown,
): Effect.Effect<number> =>
  Effect.promise(() =>
    fetch(`${origin}/api/v1/operations`, {
      body: JSON.stringify({
        kind: "request",
        messageId: "request_raw",
        payload,
        protocolVersion: "maia.protocol/v1alpha1",
      }),
      headers: new Headers([
        ["content-type", "application/json"],
        ...headers.map(([name, value]): [string, string] => [name, value]),
      ]),
      method: "POST",
    }).then((response) => response.status),
  );

type Served = Effect.Success<typeof serve>;

const messageCount = (served: Served): number =>
  Number(
    served.fixture.raw
      .prepare("SELECT COUNT(*) AS count FROM session_messages")
      .get()?.count,
  );

/** A running Session and its credential, as a worker would hold them. */
const joined = (served: Served, name: string) =>
  Effect.gen(function* () {
    const created = yield* served.fixture.operator({
      method: "session.create",
      parameters: {
        commandId: `command_http_${name}`,
        expectedRevision: "0",
        workspaceId: served.fixture.workspaceId,
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("Expected Session.");
    served.fixture.run(created.session.id);
    const launch = yield* served.fixture.launch(created.session.id);
    yield* Effect.addFinalizer(() => launch.end);
    return {
      authorization: [
        "authorization",
        `Maia-Session ${launch.credential.toString("base64url")}`,
      ] as const,
      id: created.session.id,
    };
  });

it.effect(
  "a Session's mailbox request cannot name another sender, mailbox or Workspace",
  () =>
    Effect.gen(function* () {
      const served = yield* serve;
      const sender = yield* joined(served, "sender");
      const recipient = yield* joined(served, "recipient");
      const send = {
        body: "hello",
        commandId: "command_forged",
        recipientSessionId: recipient.id,
        subject: "subject",
      };
      const forged = [
        { parameters: { ...send, senderSessionId: recipient.id } },
        { parameters: { ...send, workspaceId: "workspace_elsewhere" } },
        { parameters: { ...send, actorId: "actor_local_user" } },
        { parameters: send, sessionId: recipient.id },
        { parameters: send, workspaceId: "workspace_elsewhere" },
      ].map((fields) => ({ method: "session.message.send", ...fields }));
      const statuses = yield* Effect.forEach(
        [
          ...forged,
          {
            method: "session.inbox.check",
            parameters: { sessionId: sender.id },
          },
        ],
        (payload) => post(served.origin, [sender.authorization], payload),
      );
      expect(statuses).toEqual(statuses.map(() => 400));
      expect(messageCount(served)).toBe(0);
      expect(
        yield* post(served.origin, [sender.authorization], {
          method: "session.message.send",
          parameters: send,
        }),
      ).toBe(200);
      expect(messageCount(served)).toBe(1);
    }).pipe(Effect.scoped),
);

it.effect(
  "a worker reaches the Node over loopback HTTP with its own credential and no operator bearer",
  () =>
    Effect.gen(function* () {
      const { fixture, origin } = yield* serve;
      const sessionId = yield* fixture
        .operator({
          method: "session.create",
          parameters: {
            commandId: "command_http_worker",
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        })
        .pipe(
          Effect.map((result) =>
            "session" in result
              ? (result.session as { readonly id: string }).id
              : "",
          ),
        );
      fixture.run(sessionId);
      const credential = (yield* fixture.launch(sessionId)).credential.toString(
        "base64url",
      );
      const connection = yield* connectSessionNodeApiEffect({
        credential,
        origin,
      }).pipe(Effect.provideService(Crypto.Crypto, fixedCrypto));
      expect(
        yield* connection.client.showCurrentContext(
          {},
          { messageId: "request_context" },
        ),
      ).toMatchObject({
        principal: { id: sessionId, kind: "session" },
        role: "worker",
      });
      const denied = yield* Effect.flip(
        connection.client.createSession(
          {
            commandId: "command_http_child",
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
          { messageId: "request_child" },
        ),
      );
      expect(denied).toBeInstanceOf(MaiaClientError);
      expect(denied.remoteError).toMatchObject({ code: "role_denied" });
      expect(
        yield* post(origin, [["authorization", `Maia-Session ${credential}`]], {
          method: "project.list",
          parameters: { afterCursor: "0", limit: 10 },
        }),
      ).toBe(403);
      expect(
        yield* Effect.forEach(secretSetting, (payload) =>
          post(
            origin,
            [["authorization", `Maia-Session ${credential}`]],
            payload,
          ),
        ),
      ).toEqual([403, 403]);
    }).pipe(Effect.scoped),
);

it.effect(
  "refuses a Session credential sent as a bearer, beside an attachment or non-canonical",
  () =>
    Effect.gen(function* () {
      const { fixture, origin } = yield* serve;
      const sessionId = yield* fixture
        .operator({
          method: "session.create",
          parameters: {
            commandId: "command_http_worker",
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        })
        .pipe(
          Effect.map((result) =>
            "session" in result
              ? (result.session as { readonly id: string }).id
              : "",
          ),
        );
      fixture.run(sessionId);
      const credential = (yield* fixture.launch(sessionId)).credential.toString(
        "base64url",
      );
      const refused: readonly (readonly (readonly [string, string])[])[] = [
        [["authorization", `Bearer ${credential}`]],
        [
          ["authorization", `Maia-Session ${credential}`],
          ["x-maia-invocation-credential", credential],
        ],
        [["authorization", `Maia-Session ${credential}=`]],
        [["authorization", `Maia-Session ${credential.slice(1)}`]],
        [
          [
            "authorization",
            `Maia-Session ${randomBytes(32).toString("base64url")}`,
          ],
        ],
      ];
      const attempts = yield* Effect.forEach(refused, (headers) =>
        post(origin, headers, contextShow),
      );
      expect(attempts).toEqual([401, 401, 401, 401, 401]);
      expect(
        yield* post(
          origin,
          [["authorization", `Maia-Session ${credential}`]],
          contextShow,
        ),
      ).toBe(200);
    }).pipe(Effect.scoped),
);

const serveWith = (granting: boolean) =>
  Effect.gen(function* () {
    const fixture = yield* sessionPrincipalFixture;
    const reached: string[] = [];
    const server = yield* NodeApiServer;
    const resource = yield* server.acquire({
      cursorSigningKey: randomBytes(32),
      database: fixture.database,
      executeRequest: makeLocalNodeRequestExecutor({
        executeControlRequest: (request) => {
          reached.push(request.method);
          return fixture.operator(request);
        },
        localCredential: operatorToken,
        status: () => Effect.die("The status path is not under test."),
      }),
      ...(granting
        ? {
            respondAsCoordinator: coordinatorResponder(
              fixture.database.approvals,
            ),
          }
        : {}),
      executeSessionRequest: fixture.sessionExecutor,
      instanceId: "instance_s1_http",
      localCredential: operatorToken,
      requestForce: Effect.void,
      requestStop: Effect.void,
    });
    return { fixture, origin: resource.origin, reached };
  }).pipe(Effect.provide(NodeApiServer.layer));

const serveCounting = serveWith(false);

/** The HTTP status and error code the Node answers a raw operation request with. */
const postFor = (
  origin: string,
  headers: readonly (readonly [string, string])[],
  payload: unknown,
) =>
  Effect.promise(() =>
    fetch(`${origin}/api/v1/operations`, {
      body: JSON.stringify({
        kind: "request",
        messageId: "request_raw",
        payload,
        protocolVersion: "maia.protocol/v1alpha1",
      }),
      headers: new Headers([
        ["content-type", "application/json"],
        ...headers.map(([name, value]): [string, string] => [name, value]),
      ]),
      method: "POST",
    }).then(async (response) => ({
      code: (
        (await response.json()) as {
          readonly payload: { readonly error?: { readonly code: string } };
        }
      ).payload.error?.code,
      status: response.status,
    })),
  );

const respond = {
  method: "approval.respond",
  parameters: {
    approvalId: "approval_01",
    commandId: "command_coordinator",
    decision: "approve",
    requestDigest: `sha256:${"a".repeat(64)}`,
  },
} as const;
const bearer = ["authorization", `Bearer ${operatorToken}`] as const;
const coordinator = ["x-maia-principal", "coordinator"] as const;

it.effect(
  "a Node with no coordinator approval executor refuses a coordinator's answer to an approval",
  () =>
    Effect.gen(function* () {
      const { origin, reached } = yield* serveCounting;
      expect(yield* postFor(origin, [bearer, coordinator], respond)).toEqual({
        code: "role_denied",
        status: 403,
      });
      expect(
        yield* postFor(origin, [bearer, coordinator], {
          method: "interaction.respond",
          parameters: {
            answer: { kind: "text", value: "yes" },
            commandId: "command_answer",
            expectedRevision: "1",
            interactionId: "interaction_01",
          },
        }),
      ).toMatchObject({ code: "role_denied", status: 403 });
      expect(reached).toEqual([]);
      const listed = yield* postFor(origin, [bearer, coordinator], {
        method: "approval.list",
        parameters: { limit: 10 },
      });
      expect(listed.status).not.toBe(403);
      expect((yield* postFor(origin, [bearer], respond)).code).not.toBe(
        "role_denied",
      );
      expect(reached).toEqual(["approval.list", "approval.respond"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a coordinator answers an approval only under its Project's grant, with a receipt naming the coordinator",
  () =>
    Effect.gen(function* () {
      const { fixture, origin, reached } = yield* serveWith(true);
      const created = yield* fixture.operator({
        method: "session.create",
        parameters: {
          commandId: "command_http_grant",
          expectedRevision: "0",
          workspaceId: fixture.workspaceId,
        },
      });
      const sessionId =
        "session" in created ? (created.session as { id: string }).id : "";
      const asked = yield* Effect.forkChild(
        fixture.database.approvals.ask({
          executor: "codex-cli",
          forSessionOffered: false,
          kind: "command",
          reason: undefined,
          sessionId,
          summary: "touch /tmp/x",
          turnId: "turn_grant",
          workspaceId: fixture.workspaceId,
        }),
      );
      const open = yield* Effect.gen(function* () {
        yield* Effect.yieldNow;
        const { items } = yield* fixture.database.approvals.list({ limit: 10 });
        return items[0] ?? (yield* Effect.fail("not yet"));
      }).pipe(Effect.eventually);
      const answer = {
        method: "approval.respond",
        parameters: {
          approvalId: open.approvalId,
          commandId: "command_http_approve",
          decision: "approve",
          requestDigest: open.requestDigest,
        },
      } as const;
      expect(yield* postFor(origin, [bearer, coordinator], answer)).toEqual({
        code: "role_denied",
        status: 403,
      });
      const guard = {
        approvalGrants: { coordinator: "decide" },
        commandId: "command_http_guard",
        expectedRevision: "0",
        limits: DEFAULT_SESSION_GUARD_LIMITS,
        projectId: fixture.projectId,
      } as const;
      const preview = yield* fixture.operator({
        method: "project.guard.preview",
        parameters: guard,
      });
      if (preview.method !== "project.guard.preview")
        return yield* Effect.die("Expected a Project guard preview.");
      yield* fixture.operator({
        method: "project.guard.confirm",
        parameters: {
          ...guard,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
        },
      });
      expect(yield* postFor(origin, [bearer, coordinator], answer)).toEqual({
        code: undefined,
        status: 200,
      });
      expect(yield* Fiber.join(asked)).toEqual({
        decision: "approve",
        forSession: false,
      });
      expect(
        fixture.raw
          .prepare(
            "SELECT actor_id AS actorId FROM command_receipts WHERE command_id = 'command_http_approve'",
          )
          .all(),
      ).toEqual([{ actorId: "coordinator:actor_local_user" }]);
      expect(
        fixture.raw
          .prepare(
            "SELECT result_json AS resultJson FROM command_receipts WHERE command_id = 'command_http_approve'",
          )
          .get(),
      ).toMatchObject({
        resultJson: expect.stringContaining('"guardRevision":"1"'),
      });
      expect(reached).not.toContain("approval.respond");
    }).pipe(Effect.scoped),
);

it.effect(
  "admits a coordinator exactly for the tools its descriptors expose",
  () =>
    Effect.gen(function* () {
      const { origin, reached } = yield* serveCounting;
      const showConnection = {
        method: "connection.show",
        parameters: { connectionId: "connection_01" },
      };
      expect(COORDINATOR_TOOL_OPERATIONS).toContain("connection.show");
      expect(
        (yield* postFor(origin, [bearer, coordinator], showConnection)).status,
      ).not.toBe(403);
      const denied = ["node.remote.list", "presentation.catalog.show"] as const;
      expect(
        denied.filter((method) =>
          (COORDINATOR_TOOL_OPERATIONS as readonly string[]).includes(method),
        ),
      ).toEqual([]);
      expect(
        yield* Effect.forEach(denied, (method) =>
          postFor(origin, [bearer, coordinator], { method, parameters: {} }),
        ),
      ).toEqual(denied.map(() => ({ code: "role_denied", status: 403 })));
      const transition = {
        commandId: "command_run",
        expectedRevision: "1",
        routineId: `routine_${"a".repeat(32)}`,
      };
      const runRoutine = [
        { method: "routine.run.preview", parameters: transition },
        {
          method: "routine.run.confirm",
          parameters: {
            ...transition,
            inputDigest: `sha256:${"a".repeat(64)}`,
            proof: "p".repeat(43),
          },
        },
      ];
      const reach = [
        { method: "node.reach.show", parameters: {} },
        {
          method: "node.reach.preview",
          parameters: { change: {}, commandId: "command_reach" },
        },
        {
          method: "node.reach.confirm",
          parameters: {
            change: {},
            commandId: "command_reach",
            inputDigest: "a".repeat(64),
            proof: "p".repeat(43),
            revision: "0",
            validUntil: "2026-11-19T10:00:30.000Z",
          },
        },
      ];
      const refused = [...runRoutine, ...reach, ...secretSetting];
      expect(
        yield* Effect.forEach(refused, (request) =>
          postFor(origin, [bearer, coordinator], request),
        ),
      ).toEqual(refused.map(() => ({ code: "role_denied", status: 403 })));
      expect(reached).toEqual(["connection.show"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "refuses a host-authority session.create from a coordinator before the Node sees it, and admits the sandboxed one",
  () =>
    Effect.gen(function* () {
      const { origin, reached } = yield* serveCounting;
      const create = {
        commandId: "command_host_coordinator",
        executor: "claude-code",
        expectedRevision: "0",
        workspaceId: "workspace_01",
      };
      expect(
        yield* postFor(origin, [bearer, coordinator], {
          method: "session.create",
          parameters: { ...create, hostAuthority: true },
        }),
      ).toEqual({ code: "role_denied", status: 403 });
      expect(reached).toEqual([]);
      yield* postFor(origin, [bearer, coordinator], {
        method: "session.create",
        parameters: create,
      });
      expect(reached).toEqual(["session.create"]);
    }).pipe(Effect.scoped),
);

const serveGuarded = Effect.gen(function* () {
  const fixture = yield* sessionPrincipalFixture;
  const reached: string[] = [];
  const server = yield* NodeApiServer;
  const resource = yield* server.acquire({
    cursorSigningKey: randomBytes(32),
    database: fixture.database,
    executeRequest: makeLocalNodeRequestExecutor({
      executeControlRequest: (request) => {
        reached.push(request.method);
        return fixture.operator(request);
      },
      localCredential: operatorToken,
      status: () => Effect.die("The status path is not under test."),
    }),
    executeSessionRequest: fixture.sessionExecutor,
    guardCoordinatedSession: (target) =>
      ("sessionId" in target ? target.sessionId : target.turnId).includes(
        "host",
      )
        ? Effect.fail(
            makeNodeRuntimeError(
              "role_denied",
              "A host Session is a person's.",
            ),
          )
        : Effect.void,
    instanceId: "instance_host_guard",
    localCredential: operatorToken,
    requestForce: Effect.void,
    requestStop: Effect.void,
  });
  return { origin: resource.origin, reached };
}).pipe(Effect.provide(NodeApiServer.layer));

it.effect(
  "keeps a coordinator from stopping, archiving, renaming, commanding, dispatching to, interrupting or cancelling a host-authority Session or its turns, and leaves the operator and sandboxed Sessions alone",
  () =>
    Effect.gen(function* () {
      const { origin, reached } = yield* serveGuarded;
      const commandId = "command_guarded";
      const revision = { commandId, expectedRevision: "1" };
      const requests = (id: string) => [
        { method: "session.stop", parameters: { ...revision, sessionId: id } },
        {
          method: "session.archive",
          parameters: { ...revision, sessionId: id },
        },
        {
          method: "session.rename",
          parameters: { ...revision, sessionId: id, title: "t" },
        },
        { method: "turn.interrupt", parameters: { ...revision, turnId: id } },
        { method: "turn.cancel", parameters: { ...revision, turnId: id } },
        // SEC-03: each coordinator tool that names a Session it changes, read from the registry.
        {
          method: "session.command.send",
          parameters: { ...revision, command: "review", sessionId: id },
        },
        {
          method: "port.lease.acquire",
          parameters: { commandId, purpose: "dev", sessionId: id },
        },
        {
          method: "run.ledger.task.dispatch",
          parameters: {
            commandId,
            expectedSessionRevision: "1",
            expectedTaskRevision: "1",
            runId: "run_one",
            sessionId: id,
            taskId: "task_one",
          },
        },
        {
          method: "run.ledger.task.settle",
          parameters: {
            commandId,
            evidence: "checked",
            expectedTaskRevision: "1",
            outcome: "succeeded",
            runId: "run_one",
            sessionId: id,
            taskId: "task_one",
          },
        },
      ];
      const asCoordinator = (id: string) =>
        Effect.forEach(requests(id), (request) =>
          postFor(origin, [bearer, coordinator], request),
        );
      expect(yield* asCoordinator("host_one")).toEqual(
        requests("host_one").map(() => ({ code: "role_denied", status: 403 })),
      );
      expect(reached).toEqual([]);
      yield* asCoordinator("box_one");
      expect(reached).toHaveLength(requests("box_one").length);
      reached.length = 0;
      yield* Effect.forEach(requests("host_one"), (request) =>
        postFor(origin, [bearer], request),
      );
      expect(reached).toHaveLength(requests("host_one").length);
    }).pipe(Effect.scoped),
);

it.effect(
  "refuses a coordinator mark with another value, twice, or beside a Session credential",
  () =>
    Effect.gen(function* () {
      const { origin, reached } = yield* serveCounting;
      const list = { method: "approval.list", parameters: { limit: 10 } };
      const failures = yield* Effect.forEach(
        [
          [bearer, ["x-maia-principal", "person"]],
          [bearer, coordinator, coordinator],
          [
            [
              "authorization",
              `Maia-Session ${randomBytes(32).toString("base64url")}`,
            ],
            coordinator,
          ],
        ] as const,
        (headers) => postFor(origin, headers, list),
      );
      expect(failures.map((failure) => failure.status)).toEqual([
        401, 401, 401,
      ]);
      expect(reached).toEqual([]);
    }).pipe(Effect.scoped),
);

const machineCredential = randomBytes(32).toString("base64url");
const machineMark = ["x-maia-principal", "machine"] as const;
const machineScheme = [
  "authorization",
  `Maia-Machine ${machineCredential}`,
] as const;

it.effect(
  "DF-08 L0 never admits a machine principal over the loopback listener, by mark or by scheme",
  () =>
    Effect.gen(function* () {
      const { origin, reached } = yield* serveCounting;
      const failures = yield* Effect.forEach(
        [
          [bearer, machineMark],
          [machineMark],
          [machineScheme],
          [machineScheme, machineMark],
          [["authorization", `Bearer ${machineCredential}`], machineMark],
        ] as const,
        (headers) => postFor(origin, headers, contextShow),
      );
      expect(failures.map((failure) => failure.status)).toEqual([
        401, 401, 401, 401, 401,
      ]);
      expect(reached).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "DF-08 L0 keeps the client principal when machine identity headers ride beside the bearer",
  () =>
    Effect.gen(function* () {
      const { origin } = yield* serve;
      const response = yield* Effect.promise(() =>
        fetch(`${origin}/api/v1/operations`, {
          body: JSON.stringify({
            kind: "request",
            messageId: "request_machine_headers",
            payload: contextShow,
            protocolVersion: "maia.protocol/v1alpha1",
          }),
          headers: new Headers([
            ["content-type", "application/json"],
            [...bearer],
            ["x-forwarded-client-cert", `Hash=${"a".repeat(64)}`],
            ["x-maia-node-id", "node_remote"],
          ]),
          method: "POST",
        }).then((answer) => answer.json()),
      );
      const { payload } = localNodeResponseEnvelopeSchema.parse(response);
      expect(payload.ok).toBe(true);
      expect(payload.ok && payload.result).toMatchObject({
        actorId: "actor_local_user",
        principal: { id: "client_local", kind: "client" },
      });
      expect(payload.ok && "machine" in (payload.result as object)).toBe(false);
    }).pipe(Effect.scoped),
);

/** Fixed IDs and timestamps on real migrated SQLite; without launching a worker. */
const seedListedSessions = (
  fixture: Effect.Success<typeof sessionPrincipalFixture>,
) => {
  ["alpha", "beta", "alpha_other"].forEach((suffix) => {
    seedSessionTestWorkspace(fixture.raw, {
      projectId: suffix === "beta" ? "project_beta" : "project_alpha",
      revision: 1n,
      workspaceId: `workspace_${suffix}`,
    });
  });
  (
    [
      ["session_beta", "workspace_beta", "idle"],
      ["session_alpha", "workspace_alpha", "idle"],
      ["session_beta_second", "workspace_beta", "failed"],
      ["session_alpha_second", "workspace_alpha_other", "failed"],
    ] as const
  ).forEach(([id, workspaceId, state]) => {
    fixture.raw
      .prepare(
        `INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES (?, ?, 1, 'pi', 'pi-rpc', ?, 1, ?, ?)`,
      )
      .run(
        id,
        workspaceId,
        state,
        "2026-10-03T00:00:00.000Z",
        "2026-10-03T00:00:00.000Z",
      );
  });
};

const callOverHttp = (
  origin: string,
  headers: readonly (readonly [string, string])[],
  call: { readonly method: string; readonly parameters: object },
) =>
  Effect.promise(() =>
    fetch(`${origin}/api/v1/operations`, {
      body: JSON.stringify({
        kind: "request",
        messageId: "request_list_scope",
        payload: call,
        protocolVersion: "maia.protocol/v1alpha1",
      }),
      headers: new Headers([
        ["content-type", "application/json"],
        ...headers.map(([name, value]): [string, string] => [name, value]),
      ]),
      method: "POST",
    }).then((response) => response.json()),
  ).pipe(
    Effect.map(
      (response) => localNodeResponseEnvelopeSchema.parse(response).payload,
    ),
  );

const listOverHttp = (
  origin: string,
  headers: readonly (readonly [string, string])[],
  projectId?: string,
) =>
  callOverHttp(origin, headers, {
    method: "session.list",
    parameters: {
      afterCursor: "0",
      limit: 10,
      ...(projectId === undefined ? {} : { projectId }),
    },
  });

it.effect(
  "a human lists every Project and may name either Project explicitly",
  () =>
    Effect.gen(function* () {
      const { fixture, origin } = yield* serve;
      seedListedSessions(fixture);
      const listed = yield* listOverHttp(origin, [bearer]);
      if (!listed.ok || listed.result.method !== "session.list")
        return yield* Effect.die("Expected the human Session list.");
      expect(listed.result.items.map((session) => session.id)).toEqual([
        "session_beta",
        "session_alpha",
        "session_beta_second",
        "session_alpha_second",
      ]);
      yield* Effect.forEach(["alpha", "beta"], (suffix) =>
        Effect.gen(function* () {
          const scoped = yield* listOverHttp(
            origin,
            [bearer],
            `project_${suffix}`,
          );
          if (!scoped.ok || scoped.result.method !== "session.list")
            return yield* Effect.die(
              "Expected the human Project Session list.",
            );
          expect(scoped.result.items.map((session) => session.id)).toEqual([
            `session_${suffix}`,
            `session_${suffix}_second`,
          ]);
        }),
      );
    }).pipe(Effect.scoped),
);

const scopedSessionClient = (
  fixture: Effect.Success<typeof sessionPrincipalFixture>,
  origin: string,
  role: SessionRole,
) =>
  Effect.gen(function* () {
    seedListedSessions(fixture);
    insertSessionLineage(fixture.raw, "session_alpha", { depth: 1, role });
    fixture.run("session_alpha");
    const credential = new Uint8Array(32).fill(42);
    yield* fixture.database.issueSessionCredential({
      credentialDigest: digestSessionCredential(credential),
      credentialId: `credential_${"a".repeat(32)}`,
      expiresAt: "2099-01-01T00:00:00.000Z",
      sessionId: "session_alpha",
    });
    return yield* connectSessionNodeApiEffect({
      credential: Buffer.from(credential).toString("base64url"),
      origin,
    }).pipe(Effect.provideService(Crypto.Crypto, fixedCrypto));
  });

(["worker", "orchestrator"] as const).forEach((role) => {
  it.effect(
    `a ${role} lists only its Project before pagination, with state and attention filters`,
    () =>
      Effect.gen(function* () {
        const { fixture, origin } = yield* serve;
        const { client } = yield* scopedSessionClient(fixture, origin, role);
        const first = yield* client.listSessions(
          { afterCursor: "0", limit: 1 },
          { messageId: "request_first" },
        );
        expect(first.items.map((session) => session.id)).toEqual([
          "session_alpha",
        ]);
        expect(first.nextCursor).toBeDefined();
        const second = yield* client.listSessions(
          { afterCursor: first.nextCursor ?? "", limit: 1 },
          { messageId: "request_second" },
        );
        expect(second.items.map((session) => session.id)).toEqual([
          "session_alpha_second",
        ]);
        expect(second.nextCursor).toBeUndefined();
        expect(second.attention?.map((item) => item.sessionId)).toEqual([
          "session_alpha_second",
        ]);
        yield* Effect.forEach(
          [
            { states: ["failed"] as const },
            { attention: true },
            { projectId: "project_alpha" },
          ],
          (filter) =>
            Effect.gen(function* () {
              const listed = yield* client.listSessions(
                { afterCursor: "0", limit: 10, ...filter },
                { messageId: "request_filter" },
              );
              expect(listed.items.map((session) => session.id)).toEqual(
                "projectId" in filter
                  ? ["session_alpha", "session_alpha_second"]
                  : ["session_alpha_second"],
              );
            }),
        );
        yield* Effect.forEach(
          ["project_beta", "project_unknown"],
          (projectId) =>
            Effect.gen(function* () {
              const error = yield* Effect.flip(
                client.listSessions(
                  { afterCursor: "0", limit: 1, projectId },
                  { messageId: "request_denied" },
                ),
              );
              expect(error.remoteError?.code).toBe("role_denied");
            }),
        );
        yield* fixture.database.revokeSessionCredential(
          `credential_${"a".repeat(32)}`,
        );
        const error = yield* Effect.flip(
          client.listSessions(
            { afterCursor: "0", limit: 1 },
            { messageId: "request_revoked" },
          ),
        );
        expect(error.remoteError?.code).toBe("authentication_failed");
      }).pipe(Effect.scoped),
  );
});

(["worker", "orchestrator"] as const).forEach((role) => {
  it.effect(
    `a ${role} lists the children of a Session in its Project and never those of another Project`,
    () =>
      Effect.gen(function* () {
        const { fixture, origin } = yield* serve;
        const { client } = yield* scopedSessionClient(fixture, origin, role);
        (
          [
            ["session_alpha_second", "session_alpha"],
            ["session_beta_second", "session_beta"],
          ] as const
        ).forEach(([sessionId, parentSessionId]) => {
          insertSessionLineage(fixture.raw, sessionId, {
            depth: 2,
            parentSessionId,
            role: "worker",
          });
        });
        const listChildren = (parentSessionId: string) =>
          client
            .listSessions(
              { afterCursor: "0", limit: 10, parentSessionId },
              { messageId: "request_children" },
            )
            .pipe(Effect.map(({ items }) => items));
        const own = yield* listChildren("session_alpha");
        expect(own.map((session) => session.id)).toEqual([
          "session_alpha_second",
        ]);
        expect(own[0]?.parentSessionId).toBe("session_alpha");
        expect(yield* listChildren("session_beta")).toEqual([]);
        expect(yield* listChildren("session_unknown")).toEqual([]);
        const human = yield* callOverHttp(origin, [bearer], {
          method: "session.list",
          parameters: {
            afterCursor: "0",
            limit: 10,
            parentSessionId: "session_beta",
          },
        });
        if (!human.ok || human.result.method !== "session.list")
          return yield* Effect.die("Expected the human Session list.");
        expect(human.result.items.map((session) => session.id)).toEqual([
          "session_beta_second",
        ]);
      }).pipe(Effect.scoped),
  );
});

(["worker", "orchestrator"] as const).forEach((role) => {
  it.effect(
    `a ${role} sees a waiting Session's status in its Project list but never the prompt`,
    () =>
      Effect.gen(function* () {
        const { fixture, origin } = yield* serve;
        const { client } = yield* scopedSessionClient(fixture, origin, role);
        yield* Effect.forkChild(
          fixture.database.approvals.ask({
            executor: "claude-code",
            forSessionOffered: false,
            kind: "question",
            options: [
              { label: "Postgres", optionId: "option_1" },
              { label: "SQLite", optionId: "option_2" },
            ],
            reason: undefined,
            sessionId: "session_alpha",
            summary: "Database\nWhich one?",
            turnId: "turn_prompt",
            workspaceId: "workspace_alpha",
          }),
        );
        const open = yield* Effect.gen(function* () {
          yield* Effect.yieldNow;
          const { items } = yield* fixture.database.approvals.list({
            limit: 10,
          });
          return items[0] ?? (yield* Effect.fail("not yet"));
        }).pipe(Effect.eventually);
        const listed = yield* client.listSessions(
          { afterCursor: "0", limit: 10 },
          { messageId: "request_prompt_list" },
        );
        const own = listed.items.find(
          (session) => session.id === "session_alpha",
        );
        expect(own?.status).toBe("question");
        expect(own?.prompt).toBeUndefined();
        const human = yield* listOverHttp(origin, [bearer]);
        if (!human.ok || human.result.method !== "session.list")
          return yield* Effect.die("Expected the human Session list.");
        const seen = human.result.items.find(
          (session) => session.id === "session_alpha",
        );
        expect(seen?.status).toBe("question");
        expect(seen?.prompt).toEqual({
          approvalId: open.approvalId,
          expiresAt: seen?.prompt?.expiresAt,
          kind: "question",
        });
        expect(JSON.stringify(human.result)).not.toContain("Which one?");
        const shown = yield* callOverHttp(origin, [bearer], {
          method: "session.show",
          parameters: { sessionId: "session_alpha" },
        });
        if (!shown.ok || shown.result.method !== "session.show")
          return yield* Effect.die("Expected the human Session.");
        expect(shown.result.session.prompt?.summary).toBe(
          "Database\nWhich one?",
        );
      }).pipe(Effect.scoped),
  );
});

it.effect(
  "an external coordinator keeps the human's whole-Node Session visibility",
  () =>
    Effect.gen(function* () {
      const { fixture, origin } = yield* serve;
      seedListedSessions(fixture);
      expect(yield* listOverHttp(origin, [bearer, coordinator])).toEqual(
        yield* listOverHttp(origin, [bearer]),
      );
      expect(
        yield* listOverHttp(origin, [bearer, coordinator], "project_beta"),
      ).toEqual(yield* listOverHttp(origin, [bearer], "project_beta"));
    }).pipe(Effect.scoped),
);

it.effect(
  "a Session with no resolvable Project scope cannot fall back to the whole Node",
  () =>
    Effect.gen(function* () {
      const { fixture, origin } = yield* serve;
      const { client } = yield* scopedSessionClient(fixture, origin, "worker");
      // Corrupt this disposable database to model an unavailable scope.
      fixture.raw.exec("PRAGMA foreign_keys = OFF");
      fixture.raw
        .prepare("DELETE FROM workspaces WHERE workspace_id = ?")
        .run("workspace_alpha");
      fixture.raw.exec("PRAGMA foreign_keys = ON");
      const error = yield* Effect.flip(
        client.listSessions(
          { afterCursor: "0", limit: 10 },
          { messageId: "request_missing_scope" },
        ),
      );
      expect(error.remoteError?.code).toBe("authentication_failed");
      const human = yield* listOverHttp(origin, [bearer]);
      if (!human.ok || human.result.method !== "session.list")
        return yield* Effect.die("Expected the remaining human Session list.");
      expect(human.result.items.map((session) => session.id)).toEqual([
        "session_beta",
        "session_beta_second",
        "session_alpha_second",
      ]);
    }).pipe(Effect.scoped),
);

const workerMcpFixture = Effect.fnUntraced(function* (
  role: SessionRole = "worker",
) {
  const { fixture, origin } = yield* serve;
  const created = yield* fixture.operator({
    method: "session.create",
    parameters: {
      commandId: "command_mcp_worker",
      expectedRevision: "0",
      ...(role === "orchestrator"
        ? { labels: { owner: "command_mcp_worker" }, role }
        : {}),
      workspaceId: fixture.workspaceId,
    },
  });
  if (created.method !== "session.create")
    return yield* Effect.die("Expected Session.");
  const sessionId = created.session.id;
  fixture.run(sessionId);
  const launch = yield* fixture.launch(sessionId);
  yield* Effect.addFinalizer(() => launch.end);
  const files = yield* FileSystem.FileSystem;
  const home = yield* files.makeTempDirectoryScoped({
    prefix: "maia-worker-mcp-",
  });
  const environment = {
    ["MAIA_HOME"]: home,
    ["MAIA_NODE_ORIGIN"]: origin,
    ["MAIA_SESSION_CREDENTIAL"]: launch.credential.toString("base64url"),
  };
  const start = (
    environment_: Readonly<Record<string, string>>,
    worker = true,
  ) =>
    startCoordinatorMcp({
      cwd: home,
      environment: environment_,
      profile: "test",
      worker,
    });
  return { environment, fixture, launch, sessionId, start };
});

const workerMcpTest = <TValue, TError>(
  program: Effect.Effect<
    TValue,
    TError,
    ChildProcessSpawner | FileSystem.FileSystem | Scope
  >,
) =>
  program.pipe(
    Effect.scoped,
    Effect.provide(NodeChildProcessSpawner.layer),
    Effect.provide(NodeFileSystem.layer),
    Effect.provide(NodePath.layer),
  );

// Each test spawns the built worker MCP: under 1 s idle, over 5 s under gate load.
const WORKER_MCP_HANG_GUARD_MS = 20_000;

(["worker", "orchestrator"] as const).forEach((role) => {
  it.effect(
    `the built worker MCP lists the ${role} role's tools, child tools for an orchestrator the guard admits a child of`,
    () =>
      workerMcpTest(
        Effect.gen(function* () {
          const { environment, fixture, start } = yield* workerMcpFixture(role);
          const mcp = yield* start(environment);
          const listed = Effect.map(mcp.listTools, ({ tools }) =>
            (tools as readonly { name: string }[]).map(({ name }) => name),
          );
          expect(yield* listed).not.toContain("session_create");
          yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
          yield* mcp.call("context_show");
          const names = yield* listed;
          const projected = workerToolDefinitions(role).map(({ name }) => name);
          expect(names.toSorted()).toEqual(projected.toSorted());
          expect(
            ["goal_set", "session_create"].every((name) =>
              names.includes(name),
            ),
          ).toBe(role === "orchestrator");
          expect(yield* mcp.close).toBe(0);
        }),
      ),
    WORKER_MCP_HANG_GUARD_MS,
  );
});

it.effect(
  "the built worker MCP uses its own Session through SQLite and loopback, then refuses a revoked credential",
  () =>
    workerMcpTest(
      Effect.gen(function* () {
        const { environment, launch, sessionId, start } =
          yield* workerMcpFixture();
        const mcp = yield* start(environment);
        const listed = yield* mcp.listTools;
        const names = (listed.tools as readonly { name: string }[]).map(
          ({ name }) => name,
        );
        expect(names.sort()).toEqual(
          workerToolDefinitions()
            .map(({ name }) => name)
            .sort(),
        );
        const context = yield* mcp.call("context_show");
        expect(context).toMatchObject({
          isError: false,
          value: {
            principal: { id: sessionId, kind: "session" },
            role: "worker",
          },
        });
        const denied = yield* mcp.call("session_create", {
          commandId: "command_mcp_denied",
          expectedRevision: "0",
          workspaceId: "workspace_other",
        });
        expect(denied.isError).toBe(true);
        yield* launch.end;
        const revoked = yield* mcp.call("node_status");
        expect(revoked.isError).toBe(true);
        expect(
          JSON.stringify([listed, context, denied, revoked]),
        ).not.toContain(environment.MAIA_SESSION_CREDENTIAL);
        expect(yield* mcp.close).toBe(0);
      }),
    ),
  WORKER_MCP_HANG_GUARD_MS,
);

it.effect(
  "the built worker MCP sends as its own Session, and the recipient reads it with its credential",
  () =>
    workerMcpTest(
      Effect.gen(function* () {
        const { environment, fixture, sessionId, start } =
          yield* workerMcpFixture();
        const peer = yield* fixture.operator({
          method: "session.create",
          parameters: {
            commandId: "command_mcp_peer",
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        });
        if (peer.method !== "session.create")
          return yield* Effect.die("Expected Session.");
        fixture.run(peer.session.id);
        const peerLaunch = yield* fixture.launch(peer.session.id);
        yield* Effect.addFinalizer(() => peerLaunch.end);
        const mcp = yield* start(environment);
        expect(
          yield* mcp.call("session_message_send", {
            body: "hello over MCP",
            commandId: "command_mcp_send",
            recipientSessionId: peer.session.id,
            subject: "greeting",
          }),
        ).toMatchObject({
          isError: false,
          value: {
            delivery: "new",
            message: { senderSessionId: sessionId },
            receipt: { actorId: `actor_${sessionId}` },
          },
        });
        expect(
          yield* fixture.asSession(peerLaunch.credential, {
            method: "session.inbox.check",
            parameters: {},
          }),
        ).toMatchObject({
          ok: true,
          result: {
            deliveries: [
              {
                message: { body: "hello over MCP", senderSessionId: sessionId },
              },
            ],
          },
        });
        expect(yield* mcp.call("session_inbox_check", {})).toMatchObject({
          isError: false,
          value: { content: "untrusted_peer", deliveries: [] },
        });
        expect(yield* mcp.close).toBe(0);
      }),
    ),
);

it.effect(
  "worker MCP refuses missing or expired credentials without operator discovery",
  () =>
    workerMcpTest(
      Effect.gen(function* () {
        const { environment, start } = yield* workerMcpFixture();
        const missingEnvironments: readonly Readonly<Record<string, string>>[] =
          [
            { ["MAIA_HOME"]: environment.MAIA_HOME },
            {
              ["MAIA_HOME"]: environment.MAIA_HOME,
              ["MAIA_NODE_ORIGIN"]: environment.MAIA_NODE_ORIGIN,
            },
          ];
        yield* Effect.forEach(missingEnvironments, (environment_) =>
          Effect.gen(function* () {
            const missing = yield* start(environment_);
            expect(yield* missing.call("node_status")).toMatchObject({
              isError: true,
              value: { error: { code: "configuration_invalid" } },
            });
            expect(yield* missing.close).toBe(0);
          }),
        );
        yield* TestClock.adjust("25 hours");
        // Even plain maia mcp selects worker tools when its Session environment is present.
        const expired = yield* start(environment, false);
        expect((yield* expired.call("node_status")).isError).toBe(true);
        expect(yield* expired.close).toBe(0);
      }),
    ),
  WORKER_MCP_HANG_GUARD_MS,
);

it.effect(
  "worker MCP lists only its own Project and refuses an explicit other Project",
  () =>
    workerMcpTest(
      Effect.gen(function* () {
        const { environment, fixture, sessionId, start } =
          yield* workerMcpFixture();
        seedListedSessions(fixture);
        const mcp = yield* start(environment);
        const firstPage = { afterCursor: "0", limit: 10 };
        yield* Effect.forEach(
          [{}, firstPage, { ...firstPage, projectId: fixture.projectId }],
          (parameters) =>
            Effect.gen(function* () {
              expect(yield* mcp.call("session_list", parameters)).toMatchObject(
                {
                  isError: false,
                  value: { items: [{ id: sessionId }], method: "session.list" },
                },
              );
            }),
        );
        expect(
          yield* mcp.call("session_list", {
            ...firstPage,
            projectId: "project_beta",
          }),
        ).toMatchObject({
          isError: true,
          value: { error: { code: "role_denied" } },
        });
        expect(yield* mcp.close).toBe(0);
      }),
    ),
  WORKER_MCP_HANG_GUARD_MS,
);

describe("board tasks through a Session's own credential", () => {
  it.effect(
    "records the Session the credential names as the claimant, never one the request names",
    () =>
      Effect.gen(function* () {
        const board = yield* workerWithTask;
        const { fixture, task, worker } = board;
        const claimed = yield* claimAsWorker(board, "command_claim");
        expect(claimed).toMatchObject({
          ok: true,
          result: {
            task: {
              claim: {
                claimant: {
                  agent: "worker",
                  kind: "session",
                  sessionId: worker.sessionId,
                  via: BOARD_OPERATOR,
                },
              },
              state: "claimed",
            },
          },
        });
        expect(claimantSessionOf(fixture, task.id)).toEqual({
          sessionId: worker.sessionId,
        });
      }).pipe(Effect.scoped),
  );

  it.effect("appear as held on the claimant's own session.list entry", () =>
    Effect.gen(function* () {
      const board = yield* workerWithTask;
      const { fixture, task, worker } = board;
      yield* claimAsWorker(board, "command_claim");
      const listed = yield* fixture.asSession(worker.credential, {
        method: "session.list",
        parameters: {},
      });
      expect(listed).toMatchObject({
        ok: true,
        result: {
          items: [
            {
              heldTaskCount: 1,
              heldTasks: [{ id: task.id }],
              id: worker.sessionId,
            },
          ],
          method: "session.list",
        },
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "ignores a Session the request names: the credential's Session claims, and an operator names none",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launchedWorker(fixture, "command_worker");
        const other = yield* launchedWorker(fixture, "command_other");
        const task = yield* createBoardTask(fixture, "command_create");
        const forged = {
          commandId: "command_forged",
          expectedRevision: task.revision,
          sessionId: other.sessionId,
          taskId: task.id,
        };
        const claimed = yield* fixture.asSession(worker.credential, {
          method: "board.task.claim",
          parameters: forged,
        });
        expect(claimed).toMatchObject({
          ok: true,
          result: {
            task: { claim: { claimant: { sessionId: worker.sessionId } } },
          },
        });
        expect(claimantSessionOf(fixture, task.id)).toEqual({
          sessionId: worker.sessionId,
        });
        const second = yield* createBoardTask(fixture, "command_create_second");
        const named = {
          as: "reviewer",
          commandId: "command_operator",
          expectedRevision: second.revision,
          sessionId: other.sessionId,
          taskId: second.id,
        };
        const operatorClaim = yield* fixture.operator({
          method: "board.task.claim",
          parameters: named,
        });
        expect(operatorClaim).toMatchObject({
          task: {
            claim: {
              claimant: {
                agent: "reviewer",
                kind: "session",
                via: BOARD_OPERATOR,
              },
            },
          },
        });
        expect(
          JSON.stringify(
            operatorClaim.method === "board.task.claim"
              ? operatorClaim.task.claim
              : undefined,
          ),
        ).not.toContain(other.sessionId);
        expect(claimantSessionOf(fixture, second.id)).toEqual({
          sessionId: "",
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a worker settle its own claim but never cancel or reopen",
    () =>
      Effect.gen(function* () {
        const { fixture, task, worker } = yield* workerWithTask;
        expect(
          yield* errorOf(
            fixture.asSession(worker.credential, {
              method: "board.task.cancel",
              parameters: {
                commandId: "command_cancel",
                expectedRevision: task.revision,
                taskId: task.id,
              },
            }),
          ),
        ).toBe("role_denied");
        const claimed = yield* fixture.asSession(worker.credential, {
          method: "board.task.claim",
          parameters: {
            commandId: "command_claim",
            path: "dev",
            workspaceId: fixture.workspaceId,
          },
        });
        const token =
          "result" in claimed &&
          typeof claimed.result === "object" &&
          claimed.result !== null &&
          "claimToken" in claimed.result
            ? claimed.result.claimToken
            : "";
        const completed = yield* fixture.asSession(worker.credential, {
          method: "board.task.complete",
          parameters: {
            claimToken: token,
            commandId: "command_complete",
            expectedRevision: "2",
            result: "Done.",
            taskId: task.id,
          },
        });
        expect(completed).toMatchObject({
          ok: true,
          result: { task: { result: "Done.", state: "completed" } },
        });
        expect(
          yield* errorOf(
            fixture.asSession(worker.credential, {
              method: "board.task.reopen",
              parameters: {
                commandId: "command_reopen",
                expectedRevision: "3",
                taskId: task.id,
              },
            }),
          ),
        ).toBe("role_denied");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a worker the owner's changes: assign, promote and needs replace",
    () =>
      Effect.gen(function* () {
        const { fixture, task, worker } = yield* workerWithTask;
        const change = { expectedRevision: task.revision, taskId: task.id };
        const codes = yield* Effect.forEach(
          [
            {
              method: "board.task.assign",
              parameters: {
                ...change,
                commandId: "command_assign",
                pool: true,
              },
            },
            {
              method: "board.task.needs.replace",
              parameters: { ...change, commandId: "command_needs", needs: [] },
            },
            {
              method: "board.task.promote",
              parameters: {
                commandId: "command_promote",
                threadId: task.id,
                workspaceId: fixture.workspaceId,
              },
            },
          ] as const,
          (request) => errorOf(fixture.asSession(worker.credential, request)),
        );
        expect(codes).toEqual(["role_denied", "role_denied", "role_denied"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a Session started from the assigned Agent claim its task, and refuses another Agent's task whatever `as` names",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* fixture.connection(4);
        const [mine, theirs] = [
          `agent_${"a".repeat(32)}`,
          `agent_${"b".repeat(32)}`,
        ];
        const agents = [mine, theirs];
        agents.map((agentId) => {
          seedTestAgent(fixture.raw, { agentId, projectId: fixture.projectId });
        });
        const worker = yield* launchedWorker(fixture, "command_worker", {
          agentId: mine,
        });
        const planned = yield* fixture.operator({
          method: "board.task.plan",
          parameters: {
            commandId: "command_plan",
            tasks: agents.map((assignee, index) => ({
              assignee,
              key: `task${String(index)}`,
              path: "dev",
              text: "Fix the login.",
            })),
            workspaceId: fixture.workspaceId,
          },
        });
        if (planned.method !== "board.task.plan")
          return yield* Effect.die("Expected a plan.");
        const [own, other] = planned.tasks.map((task) => ({
          commandId: `command_claim_${task.key}`,
          expectedRevision: task.revision,
          taskId: task.id,
        }));
        if (own === undefined || other === undefined)
          return yield* Effect.die("Expected two tasks.");
        const claim = (parameters: typeof own & { readonly as?: string }) =>
          fixture.asSession(worker.credential, {
            method: "board.task.claim",
            parameters,
          });
        expect(yield* errorOf(claim({ ...other, as: theirs }))).toBe(
          "board_task_assigned",
        );
        expect(claimantSessionOf(fixture, other.taskId)).toEqual({
          sessionId: "",
        });
        expect(yield* claim(own)).toMatchObject({
          ok: true,
          result: {
            task: {
              assignee: mine,
              claim: { claimant: { sessionId: worker.sessionId } },
              state: "claimed",
            },
          },
        });
      }).pipe(Effect.scoped),
  );
});

describe("board messages through a Session's own credential", () => {
  it.effect(
    "posts and replies as the credential's Session, never as one the request names",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launchedWorker(fixture, "command_worker");
        const other = yield* launchedWorker(fixture, "command_other");
        const forged = {
          commandId: "command_post",
          path: "dev",
          sessionId: other.sessionId,
          text: "Plan the release.",
          workspaceId: fixture.workspaceId,
        };
        const posted = yield* fixture.asSession(worker.credential, {
          method: "board.message.post",
          parameters: forged,
        });
        expect(posted).toMatchObject({
          ok: true,
          result: {
            message: {
              author: {
                agent: "worker",
                kind: "session",
                sessionId: worker.sessionId,
                via: BOARD_OPERATOR,
              },
            },
          },
        });
        const threadId =
          "result" in posted &&
          typeof posted.result === "object" &&
          posted.result !== null &&
          "thread" in posted.result &&
          typeof posted.result.thread === "object" &&
          posted.result.thread !== null &&
          "id" in posted.result.thread &&
          typeof posted.result.thread.id === "string"
            ? posted.result.thread.id
            : "";
        expect(threadId).not.toBe("");
        expect(JSON.stringify(rootAuthorOf(fixture, threadId))).not.toContain(
          other.sessionId,
        );
        const answered = yield* fixture.asSession(other.credential, {
          method: "board.message.reply",
          parameters: {
            as: "reviewer",
            commandId: "command_reply",
            text: "Ship on Friday.",
            threadId,
          },
        });
        expect(answered).toMatchObject({
          ok: true,
          result: {
            message: {
              author: {
                agent: "reviewer",
                kind: "session",
                sessionId: other.sessionId,
              },
            },
          },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a worker read and show a thread, as itself, with no more access for the name it gives",
    () =>
      Effect.gen(function* () {
        const { fixture, task, worker } = yield* workerWithTask;
        const read = yield* fixture.asSession(worker.credential, {
          method: "board.path.read",
          parameters: {
            as: "admin",
            path: "dev",
            workspaceId: fixture.workspaceId,
          },
        });
        expect(read).toMatchObject({
          ok: true,
          result: {
            actor: {
              agent: "admin",
              kind: "session",
              sessionId: worker.sessionId,
            },
            items: [{ id: task.id, state: "ready" }],
          },
        });
        const shown = yield* fixture.asSession(worker.credential, {
          method: "board.thread.show",
          parameters: { threadId: task.id },
        });
        expect(shown).toMatchObject({
          ok: true,
          result: { task: { id: task.id }, thread: { id: task.id } },
        });
        expect(
          yield* errorOf(
            fixture.asSession(worker.credential, {
              method: "board.path.read",
              parameters: {
                as: "admin",
                path: "dev",
                workspaceId: "workspace_other",
              },
            }),
          ),
        ).toBe("role_denied");
      }).pipe(Effect.scoped),
  );
});

describe("the spawn caps on an orchestrator's own children (D-338)", () => {
  it.effect(
    "refuses a 5th live child at the spawn concurrency cap, below the Session guard's 8 (D-338)",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(8);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const drive = driver(fixture, lead);
        yield* Effect.forEach(
          [1, 2, 3, 4],
          (index) =>
            drive.create(`command_child_${String(index)}`, { connectionId }),
          { discard: true },
        );
        const refused = yield* drive
          .create("command_child_5", { connectionId })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({ code: "spawn_concurrency_exceeded" });
        expect(refused.message).toMatch(/concurrency cap is 4/u);
        // The Node refuses a coding child before it provisions the worktree.
        expect(
          yield* errorOf(
            drive.create("command_child_coding", {
              connectionId,
              worktree: CODING_WORKTREE,
            }),
          ),
        ).toBe("spawn_concurrency_exceeded");
        expect(fixture.worktrees.created).toEqual([]);
        expect(
          count(
            fixture,
            "SELECT COUNT(*) AS count FROM session_lineage WHERE parent_session_id = ?",
            lead.sessionId,
          ),
        ).toBe(4);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets the lower limit win: a Session guard below the cap names its own limit",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 2 });
        const connectionId = yield* fixture.connection(8);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const drive = driver(fixture, lead);
        yield* drive.create("command_child_1", { connectionId });
        yield* drive.create("command_child_2", { connectionId });
        expect(
          yield* errorOf(drive.create("command_child_3", { connectionId })),
        ).toBe("guard_live_children_exceeded");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a child at spawn depth 4 through the Session path, naming the depth cap",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(8);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        // The orchestrator sits at spawn depth 3, as a delegation records it.
        fixture.raw
          .prepare(
            `INSERT INTO session_delegations(
              child_session_id, parent_session_id, bound_host_authority,
              created_at, depth
            ) VALUES (?, 'session_elsewhere', 0, '2026-11-26T00:00:00.000Z', 3)`,
          )
          .run(lead.sessionId);
        const refused = yield* driver(fixture, lead)
          .create("command_grandchild", { connectionId })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({ code: "spawn_depth_exceeded" });
        expect(refused.message).toMatch(/depth cap is 3; .* depth 4/u);
      }).pipe(Effect.scoped),
  );
});
