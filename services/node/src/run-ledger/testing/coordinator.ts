import type {
  RunLedgerRun,
  RunLedgerTaskListResult,
  RunLedgerTaskSummary,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  ledger,
  sessionRevision,
  type Swarm,
  turnRequest,
  unique,
  waitAnyTurn,
} from "./swarm.js";

/** What a coordinator works from; after a restart it rebuilds these from the Node. */
export type CoordinatorMemory = {
  readonly runId: string;
  readonly sessionIds: readonly string[];
};

export type CoordinatorTally = {
  dispatches: number;
  settlements: number;
};

const listTasks = (swarm: Swarm, runId: string, ready?: true) =>
  Effect.flatMap(
    ledger(swarm, {
      method: "run.ledger.task.list",
      parameters: { runId, ...(ready === undefined ? {} : { ready }) },
    }),
    (result) =>
      result.method === "run.ledger.task.list"
        ? Effect.succeed<RunLedgerTaskListResult>(result)
        : Effect.die("run.ledger.task.list"),
  );

const activeDispatch = (task: RunLedgerTaskSummary) => {
  const last = task.dispatches.at(-1);
  return last?.state === "active" ? last : undefined;
};

const PENDING = new Set(["dispatching", "queued", "running"]);

/** Settles one ended dispatch from its turn's state; a pending turn stays pending. */
const settleIfEnded = (
  swarm: Swarm,
  task: RunLedgerTaskSummary,
  tally: CoordinatorTally,
) =>
  Effect.gen(function* () {
    const dispatch = activeDispatch(task);
    if (dispatch === undefined) return;
    const shown = yield* turnRequest(swarm, {
      method: "turn.show",
      parameters: { turnId: dispatch.turnId },
    });
    if (shown.method !== "turn.show") return yield* Effect.die("turn.show");
    if (PENDING.has(shown.turn.state)) return;
    const succeeded = shown.turn.state === "completed";
    yield* ledger(swarm, {
      method: "run.ledger.task.settle",
      parameters: {
        commandId: unique("command_settle"),
        evidence: `Turn ${shown.turn.id} ended ${shown.turn.state}.`,
        expectedTaskRevision: task.revision,
        outcome: succeeded ? "succeeded" : "failed",
        runId: task.runId,
        sessionId: dispatch.sessionId,
        taskId: task.id,
      },
    });
    tally.settlements += 1;
  });

const settleEnded = (
  swarm: Swarm,
  tasks: readonly RunLedgerTaskSummary[],
  tally: CoordinatorTally,
) => Effect.forEach(tasks, (task) => settleIfEnded(swarm, task, tally));

/** Waits for any active dispatch's turn, then settles every one that ended. */
export const settleNextEnded = (
  swarm: Swarm,
  runId: string,
  tally: CoordinatorTally,
) =>
  Effect.gen(function* () {
    const tasks = yield* listTasks(swarm, runId);
    const waiting = tasks.items.flatMap(
      (task) => activeDispatch(task)?.turnId ?? [],
    );
    if (waiting.length > 0) yield* waitAnyTurn(swarm, waiting.slice(0, 16));
    yield* settleEnded(swarm, (yield* listTasks(swarm, runId)).items, tally);
    return yield* listTasks(swarm, runId);
  });

/** Pairs ready Tasks with Sessions that hold no active dispatch. */
const dispatchReady = (
  swarm: Swarm,
  memory: CoordinatorMemory,
  tally: CoordinatorTally,
) =>
  Effect.gen(function* () {
    const all = yield* listTasks(swarm, memory.runId);
    const busy = new Set(
      all.items.flatMap((task) => activeDispatch(task)?.sessionId ?? []),
    );
    const idle = memory.sessionIds.filter((id) => !busy.has(id));
    const ready = yield* listTasks(swarm, memory.runId, true);
    yield* Effect.forEach(ready.items.slice(0, idle.length), (task, index) =>
      Effect.gen(function* () {
        const sessionId = idle[index] ?? "";
        yield* ledger(swarm, {
          method: "run.ledger.task.dispatch",
          parameters: {
            commandId: unique("command_dispatch"),
            expectedSessionRevision: yield* sessionRevision(swarm, sessionId),
            expectedTaskRevision: task.revision,
            runId: memory.runId,
            sessionId,
            taskId: task.id,
          },
        });
        tally.dispatches += 1;
      }),
    );
  });

/** One round rebuilt from the ledger alone: settle what ended, dispatch what is ready, wait. */
export const coordinatorRound = (
  swarm: Swarm,
  memory: CoordinatorMemory,
  tally: CoordinatorTally,
): Effect.Effect<RunLedgerRun, unknown> =>
  Effect.gen(function* () {
    const settledBefore = tally.settlements;
    const before = yield* listTasks(swarm, memory.runId);
    yield* settleEnded(swarm, before.items, tally);
    yield* dispatchReady(swarm, memory, tally);
    const after = yield* listTasks(swarm, memory.runId);
    const waiting = after.items.flatMap(
      (task) => activeDispatch(task)?.turnId ?? [],
    );
    if (waiting.length > 0 && tally.settlements === settledBefore)
      yield* waitAnyTurn(swarm, waiting.slice(0, 16));
    return after.run;
  });

/** Runs rounds until the Run leaves `open` or the round budget ends. */
export const coordinate = (
  swarm: Swarm,
  memory: CoordinatorMemory,
  input: { readonly maxRounds: number; readonly tally: CoordinatorTally },
): Effect.Effect<RunLedgerRun, unknown> =>
  Effect.flatMap(coordinatorRound(swarm, memory, input.tally), (run) =>
    run.state === "open" && input.maxRounds > 1
      ? coordinate(swarm, memory, { ...input, maxRounds: input.maxRounds - 1 })
      : Effect.succeed(run),
  );
