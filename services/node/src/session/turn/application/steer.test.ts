import { it } from "@effect/vitest";
import type { TurnSendResult } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeExecutorRegistry } from "../../../harness/registry/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { testRegistration } from "../../../testing/executor-registry.js";
import { makePreviewProofs } from "../../preview-proof/index.js";

import { executeTurnRequest, type TurnRequestServices } from "./requests.js";
import { STEER_PREVIEW_TTL_MS, steerDigest } from "./steer.js";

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

const stoppedRuntime = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () =>
    Effect.die("The steer interrupted through the runtime."),
  observeSessions: Effect.succeed([]),
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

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
  /** The Session has no executor. */
  readonly noExecutor?: boolean;
  /** The send a Node already recorded under the command ID. */
  readonly recorded?: boolean;
  readonly revision?: string;
  readonly state?: "dispatching" | "interrupted" | "queued" | "running";
};

/** One Node that records each send and interrupt its database receives. */
const makeNode = Effect.fn("makeNode")(function* (world: World = {}) {
  const sends: unknown[] = [];
  const interrupts: unknown[] = [];
  const kind = world.noExecutor === true ? undefined : "test-steer";
  const live = {
    revision: world.revision ?? "4",
    state: world.state ?? "running",
  };
  const executors = yield* makeExecutorRegistry([
    testRegistration("test-steer", stoppedRuntime, world.capabilities),
  ]);
  const services: TurnRequestServices = {
    database: {
      acknowledgeTurnInterrupt: unexpected,
      cancelTurn: unexpected,
      claimPreparedTurnInterrupt: unexpected,
      fenceTurnInterruptUnknown: unexpected,
      findCommand: ({ method }) =>
        Effect.succeed(
          world.recorded === true && method === "turn.send"
            ? recordedSend
            : undefined,
        ),
      prepareTurnInterrupt: (input) =>
        Effect.suspend(() => {
          interrupts.push(input);
          return Effect.fail(interruptReached);
        }),
      previewProofs: makePreviewProofs(),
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
  return { interrupts, live, sends, services };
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
