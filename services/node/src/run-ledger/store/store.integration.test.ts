import { performance } from "node:perf_hooks";

import type { RunLedgerTaskSummary } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  coordinate,
  type CoordinatorMemory,
  type CoordinatorTally,
  settleNextEnded,
} from "../testing/coordinator.js";
import {
  createConnection,
  FLAKY_MARKER,
  ledger,
  registerWorkspace,
  sessionRequest,
  sessionRevision,
  startExecutorSession,
  type Swarm,
  unique,
  withSwarm,
} from "../testing/swarm.js";

const key = (index: number): string => `t${String(index).padStart(2, "0")}`;

/**
 * Twenty Tasks within the graph bounds: t01 fans out to t02..t09, each
 * continues in t10..t17, t18 and t19 join four branches each, and t20 joins
 * both. t05 fails its first dispatch.
 */
const dependenciesOf = (index: number): readonly string[] => {
  if (index === 1) return [];
  if (index <= 9) return [key(1)];
  if (index <= 17) return [key(index - 8)];
  if (index === 18) return [key(10), key(11), key(12), key(13)];
  if (index === 19) return [key(14), key(15), key(16), key(17)];
  return [key(18), key(19)];
};

const twentyTaskGraph = () =>
  Array.from({ length: 20 }, (_, offset) => {
    const index = offset + 1;
    return {
      clientKey: key(index),
      dependsOn: [...dependenciesOf(index)],
      objective:
        index === 5
          ? `Task ${key(index)} ${FLAKY_MARKER}`
          : `Task ${key(index)}.`,
    };
  });

/** Two Codex and two Claude Code Sessions on their own accounts. */
const startSwarm = (swarm: Swarm) =>
  Effect.gen(function* () {
    const { projectId, workspaceId } = yield* registerWorkspace(
      swarm,
      unique("swarm"),
    );
    const codex = yield* createConnection(swarm, "codex-cli", projectId);
    const claude = yield* createConnection(swarm, "claude-code", projectId);
    const sessionIds = yield* Effect.all(
      [codex, codex, claude, claude].map((connectionId) =>
        startExecutorSession(swarm, { connectionId, workspaceId }),
      ),
    );
    const created = yield* ledger(swarm, {
      method: "run.ledger.create",
      parameters: {
        commandId: unique("command_create"),
        tasks: twentyTaskGraph(),
        workspaceId,
      },
    });
    if (created.method !== "run.ledger.create")
      return yield* Effect.die("run.ledger.create");
    return { projectId, runId: created.run.id, sessionIds, workspaceId };
  });

/**
 * What a restarted coordinator that kept nothing but its Project and Workspace ids
 * rebuilds: its open Run from the ledger and its Sessions from the Node's
 * Session list. The Tasks, their dispatches and turns then come from
 * run.ledger.task.list.
 */
const rebuildMemory = (
  swarm: Swarm,
  input: { readonly projectId: string; readonly workspaceId: string },
) =>
  Effect.gen(function* () {
    const runs = yield* ledger(swarm, {
      method: "run.ledger.list",
      parameters: { limit: 10, workspaceId: input.workspaceId },
    });
    if (runs.method !== "run.ledger.list")
      return yield* Effect.die("run.ledger.list");
    const sessions = yield* sessionRequest(swarm, {
      method: "session.list",
      parameters: { afterCursor: "0", limit: 50, projectId: input.projectId },
    });
    if (sessions.method !== "session.list")
      return yield* Effect.die("session.list");
    const memory: CoordinatorMemory = {
      runId: runs.items.find((run) => run.state === "open")?.id ?? "",
      sessionIds: sessions.items
        .filter(
          (session) =>
            session.workspaceId === input.workspaceId &&
            session.state === "running",
        )
        .map((session) => session.id),
    };
    return memory;
  });

const listTasks = (swarm: Swarm, runId: string) =>
  Effect.flatMap(
    ledger(swarm, { method: "run.ledger.task.list", parameters: { runId } }),
    (result) =>
      result.method === "run.ledger.task.list"
        ? Effect.succeed(result)
        : Effect.die("run.ledger.task.list"),
  );

const turnReceiptCount = (swarm: Swarm) =>
  Effect.map(
    swarm.database.listReceipts({ limit: 32, method: "turn.send" }),
    (page) => page.items.length,
  );

// Each test drives 21 dispatches through a real SQLite file: about 2 s idle, 6 to 9 s under gate load.
describe("Run ledger acceptance over executor Sessions", () => {
  it("runs a 20-task graph to completion on Codex and Claude Code Sessions", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const memory = yield* startSwarm(swarm);
        const tally: CoordinatorTally = { dispatches: 0, settlements: 0 };
        const startedAt = performance.now();
        const run = yield* coordinate(swarm, memory, { maxRounds: 200, tally });
        const wallMilliseconds = performance.now() - startedAt;
        const tasks = yield* listTasks(swarm, memory.runId);
        return {
          prompts: swarm.prompts.length,
          run,
          tally,
          tasks: tasks.items,
          turnReceipts: yield* turnReceiptCount(swarm),
          wallMilliseconds,
        };
      }),
    );
    process.stdout.write(
      `${JSON.stringify({ dispatches: outcome.tally.dispatches, measure: "run_ledger_twenty_task_graph", tasks: outcome.tasks.length, wallMilliseconds: Math.round(outcome.wallMilliseconds) })}\n`,
    );
    expect(outcome.run).toMatchObject({
      state: "succeeded",
      taskCounts: {
        active: 0,
        blocked: 0,
        ready: 0,
        stopped: 0,
        succeeded: 20,
      },
    });
    expect(outcome.tally).toEqual({ dispatches: 21, settlements: 21 });
    expect(outcome.prompts).toBe(21);
    expect(outcome.turnReceipts).toBe(21);
    const flaky = outcome.tasks.find((task) => task.clientKey === "t05");
    expect(flaky?.dispatches.map((dispatch) => dispatch.state)).toEqual([
      "failed",
      "succeeded",
    ]);
    expect(
      new Set(
        outcome.tasks.flatMap((task) =>
          task.dispatches.map((dispatch) => dispatch.sessionId),
        ),
      ).size,
    ).toBe(4);
  }, 20_000);

  it("rebuilds a restarted coordinator from the ledger alone, a lost dispatch included", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const started = yield* startSwarm(swarm);
        const first: CoordinatorTally = { dispatches: 0, settlements: 0 };
        yield* coordinate(swarm, started, { maxRounds: 3, tally: first });
        const midRun = yield* settleNextEnded(swarm, started.runId, first);
        // The first coordinator sends one more dispatch, then dies before reading the answer.
        const lost = yield* lostDispatch(swarm, started, midRun.items);
        // The restarted coordinator kept its Project and Workspace ids alone.
        const rebuilt = yield* rebuildMemory(swarm, started);
        const retried = yield* ledger(swarm, {
          method: "run.ledger.task.dispatch",
          parameters: lost.parameters,
        });
        const second: CoordinatorTally = { dispatches: 0, settlements: 0 };
        const run = yield* coordinate(swarm, rebuilt, {
          maxRounds: 200,
          tally: second,
        });
        return {
          first,
          lost,
          midRun: midRun.run,
          rebuilt,
          retried,
          run,
          second,
          started,
          turnReceipts: yield* turnReceiptCount(swarm),
        };
      }),
    );
    expect(outcome.midRun.state).toBe("open");
    expect(outcome.midRun.taskCounts.succeeded).toBeGreaterThan(0);
    expect(outcome.rebuilt.runId).toBe(outcome.started.runId);
    expect([...outcome.rebuilt.sessionIds].sort()).toEqual(
      [...outcome.started.sessionIds].sort(),
    );
    expect(outcome.retried).toMatchObject({
      delivery: "duplicate",
      turn: { id: outcome.lost.turnId },
    });
    expect(outcome.run.state).toBe("succeeded");
    expect(outcome.first.dispatches + 1 + outcome.second.dispatches).toBe(21);
    expect(outcome.first.settlements + outcome.second.settlements).toBe(21);
    expect(outcome.turnReceipts).toBe(21);
  }, 20_000);

  it("rebuilds a coordinator that restarts before its first dispatch", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const started = yield* startSwarm(swarm);
        const rebuilt = yield* rebuildMemory(swarm, started);
        const tally: CoordinatorTally = { dispatches: 0, settlements: 0 };
        return {
          rebuilt,
          run: yield* coordinate(swarm, rebuilt, { maxRounds: 200, tally }),
          started,
          tally,
        };
      }),
    );
    expect(outcome.rebuilt.runId).toBe(outcome.started.runId);
    expect([...outcome.rebuilt.sessionIds].sort()).toEqual(
      [...outcome.started.sessionIds].sort(),
    );
    expect(outcome.run.state).toBe("succeeded");
    expect(outcome.tally).toEqual({ dispatches: 21, settlements: 21 });
  }, 20_000);
});

/** Dispatches the first ready Task to an idle Session and keeps the request alone. */
const lostDispatch = (
  swarm: Swarm,
  memory: CoordinatorMemory,
  tasks: readonly RunLedgerTaskSummary[],
) =>
  Effect.gen(function* () {
    const busy = new Set(
      tasks.flatMap((task) => {
        const last = task.dispatches.at(-1);
        return last?.state === "active" ? [last.sessionId] : [];
      }),
    );
    const sessionId = memory.sessionIds.find((id) => !busy.has(id));
    const task = tasks.find((candidate) => candidate.state === "ready");
    if (sessionId === undefined || task === undefined)
      return yield* Effect.die(
        "A ready Task and an idle Session were expected.",
      );
    const parameters = {
      commandId: unique("command_dispatch"),
      expectedSessionRevision: yield* sessionRevision(swarm, sessionId),
      expectedTaskRevision: task.revision,
      runId: memory.runId,
      sessionId,
      taskId: task.id,
    };
    const sent = yield* ledger(swarm, {
      method: "run.ledger.task.dispatch",
      parameters,
    });
    if (sent.method !== "run.ledger.task.dispatch")
      return yield* Effect.die("run.ledger.task.dispatch");
    return { parameters, turnId: sent.turn.id };
  });
