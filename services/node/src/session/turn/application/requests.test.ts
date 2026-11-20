import type { TurnSendResult } from "@maiaos/protocol";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import { makeExecutorRegistry } from "../../../harness/registry/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  testExecutorRegistry,
  testRegistration,
} from "../../../testing/executor-registry.js";

import { executeTurnRequest, sendTurnRequest } from "./requests.js";

const unexpectedInterrupt = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "internal_error",
      "The unexpected turn interrupt path was attempted.",
    ),
  );

const createdAt = "2026-08-10T08:00:00.000Z";

const result: TurnSendResult = {
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "4",
    commandId: "command_turn_wakeup",
    createdAt,
    eventCursor: "4",
    method: "turn.send",
    receiptId: "receipt_turn_wakeup",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_wakeup", type: "turn" },
    updatedAt: createdAt,
  },
  turn: {
    createdAt,
    id: "turn_wakeup",
    input: { text: "Inspect the repository.", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_wakeup",
    sessionRevision: "4",
    state: "queued",
    updatedAt: createdAt,
  },
};

const readCodexSessionIdentity = () =>
  Effect.succeed({ profile: "codex", runtime: "codex" } as const);
const readPiSessionIdentity = () =>
  Effect.succeed({ profile: "pi-rpc", runtime: "pi" } as const);

type TurnDatabase = Parameters<typeof executeTurnRequest>[0]["database"];

const sandboxedSession = {
  method: "session.show",
  session: {
    createdAt,
    id: "session_wakeup",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: createdAt,
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  },
} as const;

const noPersistedCommand: TurnDatabase["findCommand"] = () =>
  Effect.succeed(Option.getOrUndefined(Option.none()));

const makeDatabase = (overrides: Partial<TurnDatabase> = {}): TurnDatabase => ({
  acknowledgeTurnInterrupt: unexpectedInterrupt,
  cancelTurn: unexpectedInterrupt,
  claimPreparedTurnInterrupt: unexpectedInterrupt,
  fenceTurnInterruptUnknown: unexpectedInterrupt,
  findCommand: noPersistedCommand,
  prepareTurnInterrupt: unexpectedInterrupt,
  readSessionIdentity: readPiSessionIdentity,
  readTurnInterrupt: unexpectedInterrupt,
  readTurnQueue: unexpectedInterrupt,
  sendTurn: unexpectedInterrupt,
  settleTurnInterrupt: unexpectedInterrupt,
  showSession: () => Effect.succeed(sandboxedSession),
  showTurn: unexpectedInterrupt,
  ...overrides,
});

const sendRequest = {
  method: "turn.send",
  parameters: {
    commandId: result.receipt.commandId,
    expectedRevision: "3",
    input: result.turn.input,
    sessionId: result.turn.sessionId,
  },
} as const;

const memoryRefusal = makeNodeRuntimeError(
  "saturated",
  "Host memory headroom refused: measured 8 % available; required >= 10 % available (MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT).",
  true,
);

describe("turn request application", () => {
  it("replays an accepted command before runtime selection or wakeup", async () => {
    let sendCalls = 0;
    let wakeCalls = 0;
    const recovered = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            findCommand: () =>
              Effect.succeed({
                actorId: result.receipt.actorId,
                aggregateRevision: result.receipt.aggregateRevision,
                createdAt: result.receipt.createdAt,
                duplicate: true,
                eventCursor: result.receipt.eventCursor,
                method: result.receipt.method,
                receiptId: result.receipt.receiptId,
                resultJson: JSON.stringify(result.turn),
                targetId: result.turn.id,
                targetType: "turn",
              }),
            readSessionIdentity: unexpectedInterrupt,
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
          }),
          memoryHeadroom: Effect.die("A replay consulted the memory check."),
          pi: {
            interruptRunningTurn: unexpectedInterrupt,
            wakeSession: () =>
              Effect.sync(() => {
                wakeCalls += 1;
              }),
          },
        },
        sendRequest,
      ),
    );

    expect(recovered).toEqual({ ...result, delivery: "duplicate" });
    expect(sendCalls).toBe(0);
    expect(wakeCalls).toBe(0);
  });

  it("refuses a new turn under memory pressure before it persists or wakes anything", async () => {
    let sendCalls = 0;
    let wakeCalls = 0;
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
          }),
          memoryHeadroom: Effect.fail(memoryRefusal),
          pi: {
            interruptRunningTurn: unexpectedInterrupt,
            wakeSession: () =>
              Effect.sync(() => {
                wakeCalls += 1;
              }),
          },
        },
        sendRequest,
      ).pipe(Effect.flip),
    );

    expect(failure).toBe(memoryRefusal);
    expect(sendCalls).toBe(0);
    expect(wakeCalls).toBe(0);
  });

  it("queues a turn when the memory check passes", async () => {
    await expect(
      Effect.runPromise(
        executeTurnRequest(
          {
            database: makeDatabase({ sendTurn: () => Effect.succeed(result) }),
            memoryHeadroom: Effect.void,
            pi: {
              interruptRunningTurn: unexpectedInterrupt,
              wakeSession: () => Effect.void,
            },
          },
          sendRequest,
        ),
      ),
    ).resolves.toBe(result);
  });

  it("returns the durable Pi result when best-effort wakeup fails", async () => {
    await expect(
      Effect.runPromise(
        executeTurnRequest(
          {
            database: makeDatabase({
              sendTurn: () => Effect.succeed(result),
            }),
            pi: {
              interruptRunningTurn: unexpectedInterrupt,
              wakeSession: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "transport_failed",
                    "The runtime exited after durable acceptance.",
                    true,
                  ),
                ),
            },
          },
          sendRequest,
        ),
      ),
    ).resolves.toBe(result);
  });

  it("sends and replays a turn as the principal that asks", async () => {
    const actors: string[] = [];
    await Effect.runPromise(
      sendTurnRequest(
        {
          database: makeDatabase({
            findCommand: (input) =>
              Effect.sync(() => {
                actors.push(input.actorId);
              }).pipe(Effect.andThen(noPersistedCommand(input))),
            sendTurn: (input) =>
              Effect.sync(() => {
                actors.push(input.actorId);
                return result;
              }),
          }),
          pi: {
            interruptRunningTurn: unexpectedInterrupt,
            wakeSession: () => Effect.void,
          },
        },
        sendRequest,
        "actor_routine_1",
      ),
    );

    // The replay lookup, the lookup inside persistence, then the commit.
    expect(actors).toEqual(Array.from({ length: 3 }).fill("actor_routine_1"));
  });

  it("denies a new legacy Codex turn before persistence", async () => {
    let sendCalls = 0;
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            readSessionIdentity: readCodexSessionIdentity,
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
          }),
        },
        sendRequest,
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      code: "command_not_implemented",
      message: "Legacy Session turns cannot be mutated by this node.",
    });
    expect(sendCalls).toBe(0);
  });

  it("names the executor a persisted Session needs when it is no longer registered", async () => {
    let sendCalls = 0;
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            readSessionIdentity: readCodexSessionIdentity,
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
            showSession: () =>
              Effect.succeed({
                ...sandboxedSession,
                session: {
                  ...sandboxedSession.session,
                  executor: {
                    connectionId: "connection_gone",
                    kind: "test-gone",
                  },
                },
              }),
          }),
          executors: testExecutorRegistry({}),
        },
        sendRequest,
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      code: "command_not_implemented",
      message: "The test-gone executor is not registered on this node.",
    });
    expect(sendCalls).toBe(0);
  });

  it("keeps preserved legacy Codex turn history readable", async () => {
    const shown = {
      method: "turn.show" as const,
      turn: result.turn,
    };
    await expect(
      Effect.runPromise(
        executeTurnRequest(
          {
            database: makeDatabase({
              readSessionIdentity: readCodexSessionIdentity,
              showTurn: () => Effect.succeed(shown),
            }),
          },
          {
            method: "turn.show",
            parameters: { turnId: result.turn.id },
          },
        ),
      ),
    ).resolves.toEqual(shown);
  });

  it("routes turn.cancel and turn.queue.list to the database", async () => {
    const seen: unknown[] = [];
    const database = makeDatabase({
      cancelTurn: (input) =>
        Effect.sync(() => {
          seen.push(input.parameters);
          return {
            delivery: "new",
            method: "turn.cancel",
            outcome: "cancelled",
            receipt: { ...result.receipt, method: "turn.cancel" },
            turn: {
              ...result.turn,
              failureReason: "turn_rejected",
              state: "failed",
            },
          } as const;
        }),
      readTurnQueue: (sessionId) =>
        Effect.sync(() => {
          seen.push(sessionId);
          return {
            method: "turn.queue.list",
            queue: [],
            sessionId,
          } as const;
        }),
    });
    const cancelParameters = {
      commandId: "command_turn_cancel",
      expectedRevision: "1",
      turnId: result.turn.id,
    };

    const cancelled = await Effect.runPromise(
      executeTurnRequest(
        { database },
        { method: "turn.cancel", parameters: cancelParameters },
      ),
    );
    const listed = await Effect.runPromise(
      executeTurnRequest(
        { database },
        {
          method: "turn.queue.list",
          parameters: { sessionId: result.turn.sessionId },
        },
      ),
    );

    expect(cancelled).toMatchObject({ method: "turn.cancel" });
    expect(listed).toMatchObject({ method: "turn.queue.list", queue: [] });
    expect(seen).toEqual([cancelParameters, result.turn.sessionId]);
  });
});

describe("turn.steer request", () => {
  const steerRequest = {
    method: "turn.steer",
    parameters: {
      commandId: "command_steer_01",
      expectedRevision: "4",
      input: { text: "Use the other API.", type: "text" },
      turnId: result.turn.id,
    },
  } as const;
  const executorSession = (kind: string) =>
    Effect.succeed({
      ...sandboxedSession,
      session: {
        ...sandboxedSession.session,
        executor: { connectionId: "connection_01", kind },
      },
    });
  const stoppedRuntime = {
    activateSession: () => Effect.void,
    interruptRunningTurn: unexpectedInterrupt,
    observeSessions: Effect.succeed([]),
    stopSession: () => Effect.succeed(true),
    wakeSession: () => Effect.void,
  };

  /** Steers a queued turn on a Session whose executor declares `capabilities`; returns the failure and the sends. */
  const steerQueued = (
    kind = "test-steer",
    capabilities?: Parameters<typeof testRegistration>[2],
  ) =>
    Effect.gen(function* () {
      const sends: unknown[] = [];
      const executors = yield* makeExecutorRegistry([
        testRegistration(kind, stoppedRuntime, capabilities),
      ]);
      const failure = yield* executeTurnRequest(
        {
          database: makeDatabase({
            sendTurn: (input) =>
              Effect.sync(() => {
                sends.push(input);
                return result;
              }),
            showSession: () => executorSession(kind),
            showTurn: () =>
              Effect.succeed({ method: "turn.show", turn: result.turn }),
          }),
          executors,
        },
        steerRequest,
      ).pipe(Effect.flip);
      return { failure, sends };
    });

  it("refuses a turn that is not running before it sends anything", async () => {
    const { failure, sends } = await Effect.runPromise(steerQueued());
    expect(failure).toMatchObject({
      code: "storage_conflict",
      message:
        "The turn is queued, not running: send a turn to the Session instead of steering.",
    });
    expect(sends).toEqual([]);
  });

  it("leaves the running turn alone when the new input is refused for memory", async () => {
    const sends: unknown[] = [];
    const executors = await Effect.runPromise(
      makeExecutorRegistry([testRegistration("test-steer", stoppedRuntime)]),
    );
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            readSessionIdentity: readCodexSessionIdentity,
            sendTurn: (input) =>
              Effect.sync(() => {
                sends.push(input);
                return result;
              }),
            showSession: () => executorSession("test-steer"),
            showTurn: () =>
              Effect.succeed({
                method: "turn.show",
                turn: { ...result.turn, state: "running" },
              }),
          }),
          executors,
          memoryHeadroom: Effect.fail(memoryRefusal),
        },
        steerRequest,
      ).pipe(Effect.flip),
    );
    // An interrupt would fail on the unexpected-interrupt stubs with another code.
    expect(failure).toBe(memoryRefusal);
    expect(sends).toEqual([]);
  });

  it("names the executor and the capability an executor without interrupt lacks", async () => {
    const { failure, sends } = await Effect.runPromise(
      steerQueued("test-quiet", { queue: true, turnStart: true }),
    );
    expect(failure).toMatchObject({
      code: "command_not_implemented",
      message:
        "The test-quiet executor cannot steer: it declares no steer and no interrupt for the interrupt-restart fallback on this node.",
    });
    expect(sends).toEqual([]);
  });

  it("refuses a Session that has no executor", async () => {
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            showTurn: () =>
              Effect.succeed({ method: "turn.show", turn: result.turn }),
          }),
          executors: testExecutorRegistry({}),
        },
        steerRequest,
      ).pipe(Effect.flip),
    );
    expect(failure).toMatchObject({
      code: "command_not_implemented",
      message: "This node steers a Session that has an executor.",
    });
  });
});
