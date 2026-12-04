import { it } from "@effect/vitest";
import type { TurnSendResult } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { listAggregateEvents } from "../../../events/index.js";
import type { ExecutorRuntimeService } from "../../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  commitCommand,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { makeSessionTestDatabase } from "../../../testing/database.js";
import { testRegistration } from "../../../testing/executor-registry.js";
import { makePreviewProofs } from "../../preview-proof/index.js";
import { nativeSteerCommand } from "../storage/index.js";

import { executeTurnRequest, type TurnRequestServices } from "./requests.js";
import {
  STEER_PREVIEW_TTL_MS,
  steerDigest,
  steerProofBinding,
} from "./steer.js";

const startedAt = Date.parse("2026-11-19T10:00:00.000Z");
const createdAt = "2026-11-19T10:00:00.000Z";
const actorId = "actor_local_user";

type Bound = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly input: { readonly text: string; readonly type: "text" };
  readonly turnId: string;
};

const bound: Bound = {
  commandId: "command_steer_01",
  expectedRevision: "4",
  input: { text: "Use the other API.", type: "text" },
  turnId: "turn_held",
};

const heldTurn: TurnSendResult["turn"] = {
  createdAt,
  id: bound.turnId,
  input: { text: "Draft the plan.", type: "text" },
  revision: "2",
  schemaVersion: 1,
  sessionId: "session_01",
  sessionRevision: "4",
  state: "running",
  updatedAt: createdAt,
};

const sentTurn: TurnSendResult["turn"] = {
  ...heldTurn,
  id: "turn_steered",
  input: bound.input,
  revision: "1",
  sessionRevision: "5",
  state: "queued",
};

const sent: TurnSendResult = {
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId,
    aggregateRevision: "5",
    commandId: bound.commandId,
    createdAt,
    eventCursor: "5",
    method: "turn.send",
    receiptId: "receipt_steer_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: sentTurn.id, type: "turn" },
    updatedAt: createdAt,
  },
  turn: sentTurn,
};

const recordedSend = {
  actorId,
  aggregateRevision: sent.receipt.aggregateRevision,
  createdAt,
  duplicate: true,
  eventCursor: sent.receipt.eventCursor,
  method: "turn.send",
  receiptId: sent.receipt.receiptId,
  resultJson: JSON.stringify(sentTurn),
  targetId: sentTurn.id,
  targetType: "turn",
} as const;

const runtimeTurnId = "runtime_turn_held";

type Steer = Parameters<ExecutorRuntimeService["steerRunningTurn"]>[0];

const interruptReached = makeNodeRuntimeError(
  "internal_error",
  "The turn interrupt was reached.",
);

const unexpected = () =>
  Effect.fail(
    makeNodeRuntimeError("internal_error", "An unexpected database call."),
  );

type World = {
  /** Whether the Session's executor lacks a capability, by registration. */
  readonly capabilities?: Parameters<typeof testRegistration>[2];
  readonly memory?: TurnRequestServices["memoryHeadroom"];
  /** The executor declares steer, so a steer takes the native path. */
  readonly native?: boolean;
  /** The Session has no executor. */
  readonly noExecutor?: boolean;
  /** The send a Node already recorded under the command ID. */
  readonly recorded?: boolean;
  readonly revision?: string;
  readonly state?: "dispatching" | "interrupted" | "queued" | "running";
  /** The Node's ledger says the turn runs, but its executor no longer holds it live. */
  readonly unheld?: boolean;
};

const NATIVE_CAPABILITIES = {
  interrupt: true,
  queue: true,
  steer: true,
  turnStart: true,
} as const;

/** The executor's command table: a steer carries none of these, in any class (D-327). */
const STEER_COMMANDS = {
  commands: [
    { class: "mutating", name: "compact" },
    {
      class: "refused",
      name: "login",
      operation: "connection.login.start",
      reason: "login",
    },
  ],
  from: "1.0.0",
  transport: "test",
} as const;

type Live = {
  /** The failure the next commit reports instead of recording a receipt. */
  commitFailure?: NodeRuntimeError;
  revision: string;
  state: NonNullable<World["state"]>;
  /** The failure the executor's next native steer reports instead of delivering. */
  steerFailure?: NodeRuntimeError;
};

const alreadyUsed = makeNodeRuntimeError(
  "storage_conflict",
  "The command identifier was already used for different input.",
);

/** One Node that records each send, interrupt, native steer and receipt it receives. */
const makeNode = Effect.fn("makeNode")(function* (world: World = {}) {
  const sends: unknown[] = [];
  const interrupts: unknown[] = [];
  const steers: Steer[] = [];
  const commits: PersistedCommand[] = [];
  const receipts = new Map<
    string,
    { readonly requestDigest: string; readonly result: PersistedCommandResult }
  >();
  const delivered = new Set<string>();
  const kind = world.noExecutor === true ? undefined : "test-steer";
  const live: Live = {
    revision: world.revision ?? "4",
    state: world.state ?? "running",
  };
  const runtime: ExecutorRuntimeService = {
    activateSession: () => Effect.void,
    interruptRunningTurn: () =>
      Effect.die("The steer interrupted through the runtime."),
    observeSessions: Effect.sync(() =>
      world.unheld === true || live.state !== "running"
        ? []
        : [
            {
              runtimeThreadId: "thread_01",
              sessionId: heldTurn.sessionId,
              startedAt,
              turn: { runtimeTurnId, startedAt, turnId: bound.turnId },
            },
          ],
    ),
    steerRunningTurn: (input) =>
      Effect.suspend(() => {
        steers.push(input);
        if (live.steerFailure !== undefined)
          return Effect.fail(live.steerFailure);
        const delivery = delivered.has(input.commandId) ? "duplicate" : "new";
        delivered.add(input.commandId);
        return Effect.succeed({ delivery } as const);
      }),
    stopSession: () => Effect.succeed(true),
    wakeSession: () => Effect.void,
  };
  const executors = yield* makeExecutorRegistry([
    {
      ...testRegistration(
        "test-steer",
        runtime,
        world.native === true ? NATIVE_CAPABILITIES : world.capabilities,
      ),
      commands: STEER_COMMANDS,
    },
  ]);
  const services: TurnRequestServices = {
    database: {
      acknowledgeTurnInterrupt: unexpected,
      cancelTurn: unexpected,
      claimPreparedTurnInterrupt: unexpected,
      commit: (command) =>
        Effect.suspend(() => {
          if (live.commitFailure !== undefined)
            return Effect.fail(live.commitFailure);
          commits.push(command);
          const result: PersistedCommandResult = {
            actorId: command.actorId,
            aggregateRevision: "1",
            createdAt,
            duplicate: false,
            eventCursor: "7",
            method: command.method,
            receiptId: "receipt_native_01",
            resultJson: command.resultJson,
            targetId: command.targetId,
            targetType: command.targetType,
          };
          receipts.set(command.commandId, {
            requestDigest: command.requestDigest,
            result,
          });
          return Effect.succeed(result);
        }),
      editTurn: unexpected,
      fenceTurnInterruptUnknown: unexpected,
      findCommand: ({ commandId, method, requestDigest }) =>
        Effect.suspend(() => {
          if (method === "turn.send")
            return Effect.succeed(
              world.recorded === true ? recordedSend : undefined,
            );
          const stored =
            method === "turn.steer.confirm"
              ? receipts.get(commandId)
              : undefined;
          if (stored === undefined) return Effect.succeed(stored);
          return stored.requestDigest === requestDigest
            ? Effect.succeed({ ...stored.result, duplicate: true })
            : Effect.fail(alreadyUsed);
        }),
      prepareTurnInterrupt: (input) =>
        Effect.suspend(() => {
          interrupts.push(input);
          return Effect.fail(interruptReached);
        }),
      previewProofs: makePreviewProofs(),
      promoteTurn: unexpected,
      readSessionIdentity: () =>
        Effect.succeed({ profile: "codex", runtime: "codex" } as const),
      readTurnInterrupt: unexpected,
      readTurnQueue: unexpected,
      sendTurn: (input) =>
        Effect.sync(() => {
          sends.push(input);
          return sent;
        }),
      settleTurnInterrupt: unexpected,
      showSession: () =>
        Effect.succeed({
          method: "session.show",
          session: {
            createdAt,
            ...(kind === undefined
              ? {}
              : { executor: { connectionId: "connection_01", kind } }),
            id: heldTurn.sessionId,
            projectId: "project_01",
            revision: live.revision,
            schemaVersion: 4,
            state: "running",
            updatedAt: createdAt,
            workspaceId: "workspace_01",
            workspaceRevision: "1",
          },
        } as const),
      showTurn: () =>
        Effect.succeed({
          method: "turn.show",
          turn: { ...heldTurn, state: live.state },
        } as const),
    },
    executors,
    ...(world.memory === undefined ? {} : { memoryHeadroom: world.memory }),
  };
  return { commits, interrupts, live, sends, services, steers };
});

type Node = Effect.Success<ReturnType<typeof makeNode>>;

const preview = Effect.fn("preview")(function* (
  { services }: Node,
  parameters: Bound = bound,
) {
  const result = yield* executeTurnRequest(services, {
    method: "turn.steer.preview",
    parameters,
  });
  if (result.method !== "turn.steer.preview")
    return yield* Effect.die("A steer preview was expected.");
  return result;
});

type Preview = Effect.Success<ReturnType<typeof preview>>;

const confirmation = ({ inputDigest, proof, validUntil }: Preview) => ({
  ...bound,
  inputDigest,
  proof,
  validUntil,
});

const confirm = (
  { services }: Node,
  parameters: ReturnType<typeof confirmation>,
) => executeTurnRequest(services, { method: "turn.steer.confirm", parameters });

const confirmed = Effect.fn("confirmed")(function* (
  node: Node,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(node, parameters);
  if (result.method !== "turn.steer.confirm")
    return yield* Effect.die("A steer confirmation was expected.");
  return result;
});

describe("turn.steer.preview", () => {
  it.effect(
    "names the path and a 30 second expiry, and sends and interrupts nothing",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* makeNode();
        const minted = yield* preview(node);

        expect(minted).toMatchObject({
          ...bound,
          method: "turn.steer.preview",
          path: "interrupt-restart",
          validUntil: new Date(startedAt + STEER_PREVIEW_TTL_MS).toISOString(),
        });
        expect(minted.validUntil).toBe("2026-11-19T10:00:30.000Z");
        expect(minted.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
        expect(minted.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect(node.sends).toEqual([]);
        expect(node.interrupts).toEqual([]);
      }),
  );

  it.effect.each(["queued", "dispatching", "interrupted"] as const)(
    "refuses a %s turn: only a running turn is steered",
    (state) =>
      Effect.gen(function* () {
        const node = yield* makeNode({ state });
        const refused = yield* Effect.flip(preview(node));
        expect(refused).toMatchObject({
          code: "storage_conflict",
          message: `The turn is ${state}, not running: send a turn to the Session instead of steering.`,
        });
        expect(node.sends).toEqual([]);
      }),
  );

  it.effect("refuses a Session revision other than the one named", () =>
    Effect.gen(function* () {
      const node = yield* makeNode({ revision: "5" });
      const refused = yield* Effect.flip(preview(node));
      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The Session is at revision 5, not 4: read it again before steering.",
        retryable: true,
      });
    }),
  );

  it.effect(
    "names the executor and the capability an executor without interrupt lacks",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({
          capabilities: { queue: true, turnStart: true },
        });
        const refused = yield* Effect.flip(preview(node));
        expect(refused).toMatchObject({
          code: "command_not_implemented",
          message:
            "The test-steer executor cannot steer: it declares no steer and no interrupt for the interrupt-restart fallback on this node.",
        });
      }),
  );

  it.effect("refuses a Session that has no executor", () =>
    Effect.gen(function* () {
      const node = yield* makeNode({ noExecutor: true });
      const refused = yield* Effect.flip(preview(node));
      expect(refused).toMatchObject({
        code: "command_not_implemented",
        message: "This node steers a Session that has an executor.",
      });
    }),
  );
});

describe("turn.steer.confirm", () => {
  it.effect(
    "sends the input under the command ID, then interrupts the source turn",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* makeNode();
        const minted = yield* preview(node);

        const failure = yield* Effect.flip(confirm(node, confirmation(minted)));

        // The interrupt stub fails, so the send came first and the failure is the interrupt's.
        expect(failure).toBe(interruptReached);
        expect(node.steers).toEqual([]);
        expect(node.commits).toEqual([]);
        expect(node.sends).toMatchObject([
          {
            actorId,
            parameters: {
              commandId: bound.commandId,
              expectedRevision: "4",
              input: bound.input,
              sessionId: heldTurn.sessionId,
            },
          },
        ]);
        expect(node.interrupts).toMatchObject([
          {
            parameters: {
              commandId: `${bound.commandId}.interrupt`,
              expectedRevision: sentTurn.sessionRevision,
              turnId: bound.turnId,
            },
          },
        ]);
      }),
  );

  const tampered: readonly [
    string,
    (minted: Preview) => ReturnType<typeof confirmation>,
  ][] = [
    [
      "a proof from another preview",
      (minted) => ({
        ...confirmation(minted),
        proof: `${minted.proof.slice(0, -1)}${minted.proof.endsWith("A") ? "B" : "A"}`,
      }),
    ],
    [
      "a different digest",
      (minted) => ({
        ...confirmation(minted),
        inputDigest: "0".repeat(64),
      }),
    ],
    [
      "different input",
      (minted) => ({
        ...confirmation(minted),
        input: { text: "Delete the repository.", type: "text" },
      }),
    ],
    [
      "a different command ID",
      (minted) => ({
        ...confirmation(minted),
        commandId: "command_steer_02",
      }),
    ],
    [
      "a different Session revision",
      (minted) => ({
        ...confirmation(minted),
        expectedRevision: "3",
      }),
    ],
    [
      "a different expiry",
      (minted) => ({
        ...confirmation(minted),
        validUntil: "2026-11-19T11:00:00.000Z",
      }),
    ],
  ];

  it.effect.each(tampered)(
    "refuses %s before it sends or interrupts anything",
    ([, alter]) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* makeNode();
        const refused = yield* Effect.flip(
          confirm(node, alter(yield* preview(node))),
        );
        expect(refused).toMatchObject({
          code: "storage_conflict",
          message: "The steer confirmation no longer matches its preview.",
        });
        expect(node.sends).toEqual([]);
        expect(node.interrupts).toEqual([]);
      }),
  );

  it.effect("refuses a preview another Node minted", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const first = yield* makeNode();
      const restarted = yield* makeNode();
      const refused = yield* Effect.flip(
        confirm(restarted, confirmation(yield* preview(first))),
      );
      expect(refused).toMatchObject({
        message: "The steer confirmation no longer matches its preview.",
      });
      expect(restarted.sends).toEqual([]);
    }),
  );

  it.effect("refuses an expired confirmation but not one a moment before", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* makeNode();
      const minted = yield* preview(node);

      yield* TestClock.adjust(STEER_PREVIEW_TTL_MS - 1);
      expect(yield* Effect.flip(confirm(node, confirmation(minted)))).toBe(
        interruptReached,
      );
      expect(node.sends).toHaveLength(1);

      yield* TestClock.adjust(1);
      const refused = yield* Effect.flip(confirm(node, confirmation(minted)));
      expect(refused).toMatchObject({
        message: "The steer confirmation has expired; preview the steer again.",
      });
      expect(node.sends).toHaveLength(1);
    }),
  );

  it.effect("refuses a turn that stopped running since the preview", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* makeNode();
      const minted = yield* preview(node);
      node.live.state = "interrupted";

      const refused = yield* Effect.flip(confirm(node, confirmation(minted)));
      expect(refused).toMatchObject({
        message:
          "The turn is interrupted, not running: send a turn to the Session instead of steering.",
      });
      expect(node.sends).toEqual([]);
      expect(node.interrupts).toEqual([]);
    }),
  );

  it.effect(
    "leaves the running turn alone when the input is refused for memory",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const refusal = makeNodeRuntimeError(
          "saturated",
          "Memory headroom.",
          true,
        );
        const node = yield* makeNode({ memory: Effect.fail(refusal) });

        const failure = yield* Effect.flip(
          confirm(node, confirmation(yield* preview(node))),
        );
        expect(failure).toBe(refusal);
        expect(node.sends).toEqual([]);
        expect(node.interrupts).toEqual([]);
      }),
  );

  it.effect(
    "does not let a plain send under the same command ID stand in for the confirmation",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* makeNode({ recorded: true });
        const minted = yield* preview(node);
        const refused = yield* Effect.flip(
          confirm(node, {
            ...confirmation(minted),
            proof: `${minted.proof.slice(0, -1)}${minted.proof.endsWith("A") ? "B" : "A"}`,
          }),
        );
        expect(refused).toMatchObject({
          message: "The steer confirmation no longer matches its preview.",
        });
        expect(node.interrupts).toEqual([]);
      }),
  );

  it.effect(
    "finishes a half-done steer under its proof alone: the send is recorded and the turn no longer runs",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* makeNode({ recorded: true });
        const minted = yield* preview(node);
        yield* TestClock.adjust("1 hour");
        node.live.state = "interrupted";

        const failure = yield* Effect.flip(confirm(node, confirmation(minted)));

        expect(failure).toBe(interruptReached);
        expect(node.sends).toEqual([]);
        expect(node.interrupts).toHaveLength(1);
      }),
  );
});

const digest = (
  overrides: Partial<Bound> = {},
  actor = actorId,
  path = "interrupt-restart",
) => steerDigest(actor, { ...bound, ...overrides }, path);

describe("steerDigest", () => {
  it("binds the actor, the path and every field the person read", () => {
    const base = digest();
    const others = [
      digest({}, "actor_other"),
      digest({}, actorId, "native"),
      digest({ commandId: "command_steer_02" }),
      digest({ expectedRevision: "5" }),
      digest({ input: { text: "Other.", type: "text" } }),
      digest({ turnId: "turn_other" }),
    ];
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
    expect(digest()).toBe(base);
  });
});

const nativeNode = (world: World = {}) => makeNode({ ...world, native: true });

const otherInput = { text: "Delete the repository.", type: "text" } as const;

const noDelivery = (node: Node) => {
  expect(node.steers).toEqual([]);
  expect(node.commits).toEqual([]);
  expect(node.sends).toEqual([]);
  expect(node.interrupts).toEqual([]);
};

describe("turn.steer on an executor that declares steer", () => {
  it.effect("names the native path in the preview and delivers nothing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);

      expect(minted).toMatchObject({
        ...bound,
        method: "turn.steer.preview",
        path: "native",
      });
      expect(minted.inputDigest).toBe(digest({}, actorId, "native"));
      expect(minted.inputDigest).not.toBe(digest());
      noDelivery(node);
    }),
  );

  it.effect(
    "hands the input to the running turn once and commits one receipt, with no new turn, interrupt or restart",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const minted = yield* preview(node);

        const result = yield* confirmed(node, confirmation(minted));

        expect(result).toMatchObject({
          delivery: "new",
          method: "turn.steer.confirm",
          path: "native",
          receipt: {
            actorId,
            commandId: bound.commandId,
            method: "turn.steer.confirm",
            receiptId: "receipt_native_01",
            target: { id: bound.turnId, type: "turn" },
          },
        });
        expect(result.turn).toEqual(heldTurn);
        expect(result.source).toEqual(heldTurn);
        expect(node.steers).toEqual([
          {
            commandId: bound.commandId,
            message: bound.input.text,
            runtimeTurnId,
            sessionId: heldTurn.sessionId,
          },
        ]);
        expect(node.commits).toEqual([
          nativeSteerCommand({
            actorId,
            commandId: bound.commandId,
            requestDigest: minted.inputDigest,
            sessionId: heldTurn.sessionId,
            turnId: bound.turnId,
          }),
        ]);
        expect(node.sends).toEqual([]);
        expect(node.interrupts).toEqual([]);
      }),
  );

  it.effect(
    "replays a retry under the same command ID: the same receipt, nothing delivered again, no proof needed",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const minted = yield* preview(node);
        const first = yield* confirmed(node, confirmation(minted));

        yield* TestClock.adjust("1 hour");
        node.live.state = "interrupted";
        const retry = yield* confirmed(node, confirmation(minted));

        expect(first.delivery).toBe("new");
        expect(retry).toMatchObject({
          delivery: "duplicate",
          method: "turn.steer.confirm",
          path: "native",
          receipt: first.receipt,
        });
        expect(retry.turn.state).toBe("interrupted");
        expect(node.steers).toHaveLength(1);
        expect(node.commits).toHaveLength(1);
      }),
  );

  it.effect("refuses the same command ID with different input", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      yield* confirmed(node, confirmation(yield* preview(node)));

      const other = { ...bound, input: otherInput };
      const minted = yield* preview(node, other);
      const refused = yield* Effect.flip(
        confirm(node, {
          ...other,
          inputDigest: minted.inputDigest,
          proof: minted.proof,
          validUntil: minted.validUntil,
        }),
      );

      expect(refused).toBe(alreadyUsed);
      expect(node.steers).toHaveLength(1);
      expect(node.commits).toHaveLength(1);
    }),
  );

  it.effect("refuses a confirmation that no longer matches its preview", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);

      const refused = yield* Effect.flip(
        confirm(node, { ...confirmation(minted), input: otherInput }),
      );

      expect(refused).toMatchObject({
        message: "The steer confirmation no longer matches its preview.",
      });
      noDelivery(node);
    }),
  );

  it.effect("refuses an expired confirmation", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);

      yield* TestClock.adjust(STEER_PREVIEW_TTL_MS);
      const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

      expect(refused).toMatchObject({
        message: "The steer confirmation has expired; preview the steer again.",
      });
      noDelivery(node);
    }),
  );

  it.effect("refuses a turn that stopped running since the preview", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);
      node.live.state = "interrupted";

      const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The turn is interrupted, not running: send a turn to the Session instead of steering.",
      });
      noDelivery(node);
    }),
  );

  it.effect("refuses a Session that moved to another revision", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);
      node.live.revision = "5";

      const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The Session is at revision 5, not 4: read it again before steering.",
        retryable: true,
      });
      noDelivery(node);
    }),
  );

  it.effect(
    "refuses a turn its executor no longer holds, such as one left by a restart",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode({ unheld: true });
        const minted = yield* preview(node);

        const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

        expect(refused).toMatchObject({
          code: "storage_conflict",
          message:
            "The turn is not live in its executor: send a turn to the Session instead of steering.",
        });
        noDelivery(node);
      }),
  );

  it.effect(
    "records no receipt when the executor fails the delivery, and a retry delivers",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const minted = yield* preview(node);
        const failure = makeNodeRuntimeError(
          "outcome_unknown",
          "The executor could not take the input.",
        );
        node.live.steerFailure = failure;

        const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

        expect(refused).toBe(failure);
        expect(node.commits).toEqual([]);

        delete node.live.steerFailure;
        const retried = yield* confirmed(node, confirmation(minted));
        expect(retried.delivery).toBe("new");
        expect(node.commits).toHaveLength(1);
      }),
  );

  it.effect(
    "leaves a retry after a failed commit to the executor, which delivers nothing twice",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const minted = yield* preview(node);
        const failure = makeNodeRuntimeError(
          "storage_failed",
          "The Maia command could not be persisted.",
        );
        node.live.commitFailure = failure;

        const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

        expect(refused).toBe(failure);
        expect(node.steers).toHaveLength(1);
        expect(node.commits).toEqual([]);

        delete node.live.commitFailure;
        const retried = yield* confirmed(node, confirmation(minted));

        // The retry reached the executor again, which held the ID and delivered nothing.
        expect(node.steers).toHaveLength(2);
        expect(retried.delivery).toBe("duplicate");
        expect(node.commits).toHaveLength(1);
      }),
  );
});

const LOGIN_REFUSED =
  "/login is refused: it changes login, which Maia owns; use connection.login.start.";
const COMPACT_REFUSED =
  "/compact is a native command of the test-steer executor: send it with session.command.send, not as a turn.";

/** Text whose first word is a command the executor declares, as a harness reads it, and the refusal it gets. */
const commandSteers = [
  ["/login", LOGIN_REFUSED],
  ["/LOGIN now", LOGIN_REFUSED],
  ["  /Compact keep the plan", COMPACT_REFUSED],
  ["\uFEFF\u00A0/compact", COMPACT_REFUSED],
  ["\u200B/compact", COMPACT_REFUSED],
  ["\u2060/login\u200B", LOGIN_REFUSED],
] as const;

/** A confirmation sealed as a preview would seal it, for text no preview would pass. */
const sealedConfirmation = (node: Node, text: string, path: string) => {
  const parameters = { ...bound, input: { text, type: "text" as const } };
  const inputDigest = steerDigest(actorId, parameters, path);
  const validUntil = new Date(startedAt + STEER_PREVIEW_TTL_MS).toISOString();
  return {
    ...parameters,
    inputDigest,
    proof: node.services.database.previewProofs.seal(
      steerProofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
};

describe("a steer that carries a declared command (D-327)", () => {
  it.effect.each(
    commandSteers.flatMap(([text, message]) =>
      [true, false].map((native) => [text, message, native] as const),
    ),
  )(
    "refuses %j at preview with its refusal, %s (native: %s)",
    ([text, message, native]) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* makeNode({ native });
        const refused = yield* Effect.flip(
          preview(node, { ...bound, input: { text, type: "text" } }),
        );
        expect(refused).toMatchObject({
          code: "session_command_refused",
          message,
        });
        noDelivery(node);
      }),
  );

  it.effect.each(commandSteers)(
    "refuses %j at a native confirmation, even under a sealed proof, and delivers nothing",
    ([text, message]) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const refused = yield* Effect.flip(
          confirm(node, sealedConfirmation(node, text, "native")),
        );
        expect(refused).toMatchObject({
          code: "session_command_refused",
          message,
        });
        noDelivery(node);
      }),
  );

  it.effect(
    "refuses a command at an interrupt-restart confirmation before it sends or interrupts",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* makeNode();
        const refused = yield* Effect.flip(
          confirm(
            node,
            sealedConfirmation(node, "/login", "interrupt-restart"),
          ),
        );
        expect(refused).toMatchObject({
          code: "session_command_refused",
          message: LOGIN_REFUSED,
        });
        noDelivery(node);
      }),
  );

  it.effect.each(["/path/to/file fix this", "/clear", "//compact"])(
    "keeps %j a steer: no table holds that word",
    (text) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const parameters = { ...bound, input: { text, type: "text" as const } };
        const minted = yield* preview(node, parameters);
        yield* confirmed(node, {
          ...parameters,
          inputDigest: minted.inputDigest,
          proof: minted.proof,
          validUntil: minted.validUntil,
        });
        expect(node.steers.map(({ message }) => message)).toEqual([text]);
      }),
  );
});

describe("the native steer receipt", () => {
  const command = nativeSteerCommand({
    actorId,
    commandId: bound.commandId,
    requestDigest: digest({}, actorId, "native"),
    sessionId: heldTurn.sessionId,
    turnId: bound.turnId,
  });

  it("commits one internal event per command ID and names no input text", () => {
    const database = makeSessionTestDatabase();
    const first = commitCommand(database, command, createdAt);
    const replay = commitCommand(database, command, createdAt);
    const events = listAggregateEvents(database, {
      afterAggregateSequence: "0",
      aggregateId: bound.commandId,
      aggregateType: "turn-steer",
      limit: 10,
    });

    expect(first).toMatchObject({
      aggregateRevision: "1",
      duplicate: false,
      method: "turn.steer.confirm",
      targetId: bound.turnId,
      targetType: "turn",
    });
    expect(replay).toMatchObject({
      duplicate: true,
      receiptId: first.receiptId,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      commandId: bound.commandId,
      eventType: "turn.steered",
    });
    const payload = events[0]?.payloadJson ?? "";
    expect(JSON.parse(payload)).toEqual({
      inputDigest: command.requestDigest,
      sessionId: heldTurn.sessionId,
      turnId: bound.turnId,
    });
    expect(`${payload}${first.resultJson}`).not.toContain(bound.input.text);
  });

  it("refuses the same command ID with other input", () => {
    const database = makeSessionTestDatabase();
    commitCommand(database, command, createdAt);

    expect(findPersistedCommand(database, command)?.duplicate).toBe(true);
    expect(() =>
      findPersistedCommand(database, {
        ...command,
        requestDigest: digest({ input: otherInput }, actorId, "native"),
      }),
    ).toThrow("The command identifier was already used for different input.");
  });
});
