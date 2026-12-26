import { Effect } from "effect";
import { expect } from "vitest";

import type { ExecutorRuntimeService } from "../../../../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../../../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../../runtime/errors/index.js";
import type {
  PersistedCommand,
  PersistedCommandResult,
} from "../../../../../storage/journal/index.js";
import { testRegistration } from "../../../../../testing/fake-runtimes/index.js";
import { makePreviewProofs } from "../../../../preview-proof/index.js";
import { executeTurnRequest, type TurnRequestServices } from "../../index.js";
import { steerDigest } from "../steer/index.js";

import {
  actorId,
  alreadyUsed,
  type Bound,
  bound,
  createdAt,
  heldTurn,
  interruptReached,
  NATIVE_CAPABILITIES,
  recordedSend,
  runtimeTurnId,
  sent,
  startedAt,
  type Steer,
  STEER_COMMANDS,
  type World,
} from "./steer-records.js";

type Live = {
  /** The failure the next commit reports instead of recording a receipt. */
  commitFailure?: NodeRuntimeError;
  revision: string;
  state: NonNullable<World["state"]>;
  /** The failure the executor's next native steer reports instead of delivering. */
  steerFailure?: NodeRuntimeError;
};

type Recorded = {
  readonly commits: PersistedCommand[];
  readonly interrupts: unknown[];
  readonly sends: unknown[];
  readonly steers: Steer[];
};

type Receipts = Map<
  string,
  { readonly requestDigest: string; readonly result: PersistedCommandResult }
>;

type Database = TurnRequestServices["database"];

const unexpected = () =>
  Effect.fail(
    makeNodeRuntimeError("internal_error", "An unexpected database call."),
  );

const unexpectedDatabase = {
  acknowledgeTurnInterrupt: unexpected,
  cancelTurn: unexpected,
  claimPreparedTurnInterrupt: unexpected,
  editTurn: unexpected,
  fenceTurnInterruptUnknown: unexpected,
  promoteTurn: unexpected,
  readTurnInterrupt: unexpected,
  readTurnQueue: unexpected,
  settleTurnInterrupt: unexpected,
};

const observed = (
  world: World,
  live: Live,
): ExecutorRuntimeService["observeSessions"] =>
  Effect.sync(() =>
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
  );

const steerRunning = (
  live: Live,
  steers: Steer[],
): ExecutorRuntimeService["steerRunningTurn"] => {
  const delivered = new Set<string>();
  return (input) =>
    Effect.suspend(() => {
      steers.push(input);
      if (live.steerFailure !== undefined)
        return Effect.fail(live.steerFailure);
      const delivery = delivered.has(input.commandId) ? "duplicate" : "new";
      delivered.add(input.commandId);
      return Effect.succeed({ delivery } as const);
    });
};

const makeRuntime = (
  world: World,
  live: Live,
  steers: Steer[],
): ExecutorRuntimeService => ({
  activateSession: () => Effect.void,
  interruptRunningTurn: () =>
    Effect.die("The steer interrupted through the runtime."),
  observeSessions: observed(world, live),
  steerRunningTurn: steerRunning(live, steers),
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
});

const commitInto =
  (
    live: Live,
    commits: PersistedCommand[],
    receipts: Receipts,
  ): Database["commit"] =>
  (command) =>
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
    });

const findFrom =
  (world: World, receipts: Receipts): Database["findCommand"] =>
  ({ commandId, method, requestDigest }) =>
    Effect.suspend(() => {
      if (method === "turn.send")
        return Effect.succeed(
          world.recorded === true ? recordedSend : undefined,
        );
      const stored =
        method === "turn.steer.confirm" ? receipts.get(commandId) : undefined;
      if (stored === undefined) return Effect.succeed(stored);
      return stored.requestDigest === requestDigest
        ? Effect.succeed({ ...stored.result, duplicate: true })
        : Effect.fail(alreadyUsed);
    });

const sessionShown = (world: World, live: Live) => {
  const kind = world.noExecutor === true ? undefined : "test-steer";
  return {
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
  } as const;
};

const turnShown = (live: Live) =>
  ({
    method: "turn.show",
    turn: { ...heldTurn, state: live.state },
  }) as const;

const makeDatabase = (
  world: World,
  live: Live,
  recorded: Recorded,
): Database => {
  const receipts: Receipts = new Map();
  return {
    ...unexpectedDatabase,
    commit: commitInto(live, recorded.commits, receipts),
    findCommand: findFrom(world, receipts),
    prepareTurnInterrupt: (input) =>
      Effect.suspend(() => {
        recorded.interrupts.push(input);
        return Effect.fail(interruptReached);
      }),
    previewProofs: makePreviewProofs(),
    readSessionIdentity: () =>
      Effect.succeed({ profile: "codex", runtime: "codex" } as const),
    sendTurn: (input) =>
      Effect.sync(() => {
        recorded.sends.push(input);
        return sent;
      }),
    showSession: () => Effect.succeed(sessionShown(world, live)),
    showTurn: () => Effect.succeed(turnShown(live)),
  };
};

/** One Node that records each send, interrupt, native steer and receipt it receives. */
export const makeNode = Effect.fn("makeNode")(function* (world: World = {}) {
  const recorded: Recorded = {
    commits: [],
    interrupts: [],
    sends: [],
    steers: [],
  };
  const live: Live = {
    revision: world.revision ?? "4",
    state: world.state ?? "running",
  };
  const executors = yield* makeExecutorRegistry([
    {
      ...testRegistration(
        "test-steer",
        makeRuntime(world, live, recorded.steers),
        world.native === true ? NATIVE_CAPABILITIES : world.capabilities,
      ),
      commands: STEER_COMMANDS,
    },
  ]);
  const services: TurnRequestServices = {
    database: makeDatabase(world, live, recorded),
    executors,
    ...(world.memory === undefined ? {} : { memoryHeadroom: world.memory }),
  };
  return { ...recorded, live, services };
});

export type Node = Effect.Success<ReturnType<typeof makeNode>>;

export const preview = Effect.fn("preview")(function* (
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

export type Preview = Effect.Success<ReturnType<typeof preview>>;

export const confirmation = ({ inputDigest, proof, validUntil }: Preview) => ({
  ...bound,
  inputDigest,
  proof,
  validUntil,
});

export const confirm = (
  { services }: Node,
  parameters: ReturnType<typeof confirmation>,
) => executeTurnRequest(services, { method: "turn.steer.confirm", parameters });

export const confirmed = Effect.fn("confirmed")(function* (
  node: Node,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(node, parameters);
  if (result.method !== "turn.steer.confirm")
    return yield* Effect.die("A steer confirmation was expected.");
  return result;
});

export const digest = (
  overrides: Partial<Bound> = {},
  actor = actorId,
  path = "interrupt-restart",
) => steerDigest(actor, { ...bound, ...overrides }, path);

export const nativeNode = (world: World = {}) =>
  makeNode({ ...world, native: true });

export const otherInput = {
  text: "Delete the repository.",
  type: "text",
} as const;

export const noDelivery = (node: Node) => {
  expect(node.steers).toEqual([]);
  expect(node.commits).toEqual([]);
  expect(node.sends).toEqual([]);
  expect(node.interrupts).toEqual([]);
};
