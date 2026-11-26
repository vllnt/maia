import { DatabaseSync } from "node:sqlite";

import {
  RUN_LEDGER_TASK_AGGREGATE_TYPE,
  type RunLedgerTaskDispatchParameters,
  type RunLedgerTaskSettleParameters,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeExecutorRegistry } from "../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { checkTurnText } from "../session/index.js";

import { executeRunLedgerRequest } from "./application.js";
import type { RunLedgerResult } from "./contract.js";
import {
  createConnection,
  FAIL_MARKER,
  grantToProject,
  HANG_MARKER,
  ledger,
  registerWorkspace,
  sessionRevision,
  startExecutorSession,
  type Swarm,
  turnRequest,
  unique,
  waitAnyTurn,
  withSwarm,
} from "./testing/swarm.js";

type Method = RunLedgerResult["method"];
const expectMethod = <TMethod extends Method>(
  result: RunLedgerResult,
  method: TMethod,
): Extract<RunLedgerResult, { readonly method: TMethod }> => {
  if (result.method !== method) throw new Error(`Expected ${method}.`);
  return result as Extract<RunLedgerResult, { readonly method: TMethod }>;
};

/** A command table the executor declares, as a vendor adapter does. */
const DECLARED_COMMANDS = {
  commands: [
    { class: "mutating", name: "compact" },
    {
      class: "refused",
      name: "login",
      operation: "connection.login.start",
      reason: "login",
    },
  ],
  from: "0.0.0",
  transport: "test",
} as const;

const DIAMOND_DEPENDENCIES: Readonly<Record<string, readonly string[]>> = {
  b: ["a"],
  c: ["a"],
  d: ["b", "c"],
};

/** a → (b, c) → d, plus an independent e. */
const diamond = (objectives: Partial<Record<string, string>> = {}) =>
  ["a", "b", "c", "d", "e"].map((clientKey) => ({
    clientKey,
    dependsOn: [...(DIAMOND_DEPENDENCIES[clientKey] ?? [])],
    objective: objectives[clientKey] ?? `Task ${clientKey}.`,
  }));

const createRun = (
  swarm: Swarm,
  input: {
    readonly commandId?: string;
    readonly tasks?: ReturnType<typeof diamond>;
    readonly workspaceId: string;
  },
) =>
  Effect.map(
    ledger(swarm, {
      method: "run.ledger.create",
      parameters: {
        commandId: input.commandId ?? unique("command_create"),
        tasks: input.tasks ?? diamond(),
        workspaceId: input.workspaceId,
      },
    }),
    (result) => expectMethod(result, "run.ledger.create"),
  );

const taskByKey = (swarm: Swarm, runId: string, clientKey: string) =>
  Effect.map(
    ledger(swarm, { method: "run.ledger.task.list", parameters: { runId } }),
    (result) => {
      const task = expectMethod(result, "run.ledger.task.list").items.find(
        (item) => item.clientKey === clientKey,
      );
      if (task === undefined) throw new Error(`No Task ${clientKey}.`);
      return task;
    },
  );

const dispatch = (swarm: Swarm, parameters: RunLedgerTaskDispatchParameters) =>
  Effect.map(
    ledger(swarm, { method: "run.ledger.task.dispatch", parameters }),
    (result) => expectMethod(result, "run.ledger.task.dispatch"),
  );

const settle = (swarm: Swarm, parameters: RunLedgerTaskSettleParameters) =>
  Effect.map(
    ledger(swarm, { method: "run.ledger.task.settle", parameters }),
    (result) => expectMethod(result, "run.ledger.task.settle"),
  );

const dispatchKey = (
  swarm: Swarm,
  input: {
    readonly clientKey: string;
    readonly commandId?: string;
    readonly runId: string;
    readonly sessionId: string;
  },
) =>
  Effect.gen(function* () {
    const task = yield* taskByKey(swarm, input.runId, input.clientKey);
    return yield* dispatch(swarm, {
      commandId: input.commandId ?? unique("command_dispatch"),
      expectedSessionRevision: yield* sessionRevision(swarm, input.sessionId),
      expectedTaskRevision: task.revision,
      runId: input.runId,
      sessionId: input.sessionId,
      taskId: task.id,
    });
  });

const errorCode = <TValue, TError extends { readonly code: string }>(
  effect: Effect.Effect<TValue, TError>,
) => Effect.map(Effect.flip(effect), (error) => error.code);

const setUp = (swarm: Swarm) =>
  Effect.gen(function* () {
    const { projectId, workspaceId } = yield* registerWorkspace(
      swarm,
      unique("ledger"),
    );
    const connectionId = yield* createConnection(swarm, "codex-cli", projectId);
    return { connectionId, workspaceId };
  });

describe("Run ledger creation and the ready set", () => {
  it("records the graph and lists exactly the unblocked Tasks", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { workspaceId } = yield* setUp(swarm);
        const commandId = unique("command_create");
        const created = yield* createRun(swarm, { commandId, workspaceId });
        const replayed = yield* createRun(swarm, { commandId, workspaceId });
        const ready = expectMethod(
          yield* ledger(swarm, {
            method: "run.ledger.task.list",
            parameters: { ready: true, runId: created.run.id },
          }),
          "run.ledger.task.list",
        );
        const listed = expectMethod(
          yield* ledger(swarm, {
            method: "run.ledger.list",
            parameters: { limit: 10, workspaceId },
          }),
          "run.ledger.list",
        );
        return {
          conflict: yield* errorCode(
            createRun(swarm, {
              commandId,
              tasks: diamond({ a: "Other." }),
              workspaceId,
            }),
          ),
          created,
          listed,
          missingWorkspace: yield* errorCode(
            createRun(swarm, { workspaceId: "workspace_missing" }),
          ),
          ready,
          replayed,
        };
      }),
    );
    expect(outcome.created.delivery).toBe("new");
    expect(outcome.created.run).toMatchObject({
      state: "open",
      taskCounts: { active: 0, blocked: 3, ready: 2, stopped: 0, succeeded: 0 },
    });
    expect(outcome.replayed.delivery).toBe("duplicate");
    expect(outcome.replayed.run.id).toBe(outcome.created.run.id);
    expect(outcome.replayed.receipt.receiptId).toBe(
      outcome.created.receipt.receiptId,
    );
    expect(outcome.ready.items.map((task) => task.clientKey)).toEqual([
      "a",
      "e",
    ]);
    expect(outcome.listed.items.map((run) => run.id)).toEqual([
      outcome.created.run.id,
    ]);
    expect(outcome.conflict).toBe("storage_conflict");
    expect(outcome.missingWorkspace).toBe("resource_not_found");
  });
});

describe("Run ledger dispatch", () => {
  it("refuses a new dispatch under memory pressure and still replays a recorded one", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const sessionId = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const run = yield* createRun(swarm, { workspaceId });
        const task = yield* taskByKey(swarm, run.run.id, "a");
        const request = {
          method: "run.ledger.task.dispatch",
          parameters: {
            commandId: unique("command_dispatch"),
            expectedSessionRevision: yield* sessionRevision(swarm, sessionId),
            expectedTaskRevision: task.revision,
            runId: run.run.id,
            sessionId,
            taskId: task.id,
          },
        } as const;
        const under = (memoryHeadroom: Effect.Effect<void, NodeRuntimeError>) =>
          executeRunLedgerRequest(
            {
              database: swarm.database,
              executors: swarm.executors,
              memoryHeadroom,
              profile: "default",
            },
            request,
          );
        const pressure = Effect.fail(
          makeNodeRuntimeError("saturated", "memory below threshold", true),
        );
        const refused = yield* Effect.flip(under(pressure));
        const untouched = yield* taskByKey(swarm, run.run.id, "a");
        const accepted = yield* under(Effect.void);
        const replayed = yield* under(pressure);
        return { accepted, refused, replayed, untouched };
      }),
    );
    expect(outcome.refused).toMatchObject({ code: "saturated" });
    expect(outcome.untouched.state).not.toBe("active");
    expect(outcome.accepted).toMatchObject({ delivery: "new" });
    expect(outcome.replayed).toMatchObject({ delivery: "duplicate" });
  });

  it("queues the brief as a turn in one transaction and replays a retried command", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const sessionId = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const run = yield* createRun(swarm, { workspaceId });
        const task = yield* taskByKey(swarm, run.run.id, "a");
        const parameters = {
          commandId: unique("command_dispatch"),
          expectedSessionRevision: yield* sessionRevision(swarm, sessionId),
          expectedTaskRevision: task.revision,
          runId: run.run.id,
          sessionId,
          taskId: task.id,
        };
        const first = yield* dispatch(swarm, parameters);
        const retried = yield* dispatch(swarm, parameters);
        yield* waitAnyTurn(swarm, [first.turn.id]);
        const turnReceipt = yield* swarm.database.listReceipts({
          limit: 32,
          method: "turn.send",
        });
        return {
          first,
          prompts: [...swarm.prompts],
          retried,
          task,
          turnReceipt,
        };
      }),
    );
    expect(outcome.first).toMatchObject({
      delivery: "new",
      dispatch: { ordinal: 1, state: "active" },
      receipt: { aggregateRevision: "2", target: { type: "run_ledger_task" } },
      task: { revision: "2", state: "active" },
      turn: { input: { text: "Task a.", type: "text" }, state: "queued" },
    });
    expect(outcome.retried.delivery).toBe("duplicate");
    expect(outcome.retried.dispatch.id).toBe(outcome.first.dispatch.id);
    expect(outcome.retried.turn.id).toBe(outcome.first.turn.id);
    expect(outcome.prompts).toEqual(["Task a."]);
    expect(outcome.turnReceipt.items).toHaveLength(1);
  });

  it("refuses blocked, active, stale, busy and foreign dispatches with typed errors", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const [sessionId, otherSessionId] = yield* Effect.all([
          startExecutorSession(swarm, { connectionId, workspaceId }),
          startExecutorSession(swarm, { connectionId, workspaceId }),
        ]);
        const foreign = yield* registerWorkspace(swarm, unique("other"));
        yield* grantToProject(swarm, connectionId, foreign.projectId);
        const foreignSession = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId: foreign.workspaceId,
        });
        const run = yield* createRun(swarm, {
          tasks: diamond({ a: `Hold ${HANG_MARKER}` }),
          workspaceId,
        });
        const runId = run.run.id;
        const blocked = yield* errorCode(
          dispatchKey(swarm, { clientKey: "b", runId, sessionId }),
        );
        const used = unique("command_dispatch");
        yield* dispatchKey(swarm, {
          clientKey: "a",
          commandId: used,
          runId,
          sessionId,
        });
        const active = yield* errorCode(
          dispatchKey(swarm, {
            clientKey: "a",
            runId,
            sessionId: otherSessionId,
          }),
        );
        const e = yield* taskByKey(swarm, runId, "e");
        const stale = yield* errorCode(
          dispatch(swarm, {
            commandId: unique("command_dispatch"),
            expectedSessionRevision: yield* sessionRevision(
              swarm,
              otherSessionId,
            ),
            expectedTaskRevision: "2",
            runId,
            sessionId: otherSessionId,
            taskId: e.id,
          }),
        );
        return {
          active,
          blocked,
          busy: yield* errorCode(
            dispatchKey(swarm, { clientKey: "e", runId, sessionId }),
          ),
          foreign: yield* errorCode(
            dispatchKey(swarm, {
              clientKey: "e",
              runId,
              sessionId: foreignSession,
            }),
          ),
          reused: yield* errorCode(
            dispatchKey(swarm, {
              clientKey: "e",
              commandId: used,
              runId,
              sessionId: otherSessionId,
            }),
          ),
          stale,
          unsettled: yield* errorCode(
            Effect.flatMap(taskByKey(swarm, runId, "a"), (task) =>
              settle(swarm, {
                commandId: unique("command_settle"),
                evidence: "Too early.",
                expectedTaskRevision: task.revision,
                outcome: "failed",
                runId,
                sessionId,
                taskId: task.id,
              }),
            ),
          ),
        };
      }),
    );
    expect(outcome).toEqual({
      active: "run_task_not_ready",
      blocked: "run_task_not_ready",
      busy: "storage_conflict",
      foreign: "storage_conflict",
      reused: "storage_conflict",
      stale: "storage_conflict",
      unsettled: "run_turn_unsettled",
    });
  });
});

const turnSendReceipts = (swarm: Swarm) =>
  Effect.map(
    swarm.database.listReceipts({ limit: 32, method: "turn.send" }),
    (receipts) => receipts.items.length,
  );

const dispatchParameters = (
  swarm: Swarm,
  input: { readonly runId: string; readonly sessionId: string },
  clientKey = "a",
) =>
  Effect.gen(function* () {
    const task = yield* taskByKey(swarm, input.runId, clientKey);
    return {
      commandId: unique("command_dispatch"),
      expectedSessionRevision: yield* sessionRevision(swarm, input.sessionId),
      expectedTaskRevision: task.revision,
      runId: input.runId,
      sessionId: input.sessionId,
      taskId: task.id,
    };
  });

/** A second connection to the Node file, closed with the scope. */
const sideConnection = (swarm: Swarm) =>
  Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(swarm.databasePath)),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

describe("Run ledger dispatch failure paths", () => {
  it("refuses a dispatch the Node cannot run before recording anything", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const sessionId = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const run = yield* createRun(swarm, { workspaceId });
        const parameters = yield* dispatchParameters(swarm, {
          runId: run.run.id,
          sessionId,
        });
        const refused = yield* errorCode(
          ledger(
            swarm,
            { method: "run.ledger.task.dispatch", parameters },
            { executors: false },
          ),
        );
        const after = {
          receipts: yield* turnSendReceipts(swarm),
          sessionRevision: yield* sessionRevision(swarm, sessionId),
          task: yield* taskByKey(swarm, run.run.id, "a"),
        };
        const retried = yield* dispatch(swarm, parameters);
        const replayedWithout = yield* ledger(
          swarm,
          { method: "run.ledger.task.dispatch", parameters },
          { executors: false },
        );
        return { after, parameters, refused, replayedWithout, retried };
      }),
    );
    expect(outcome.refused).toBe("command_not_implemented");
    expect(outcome.after).toMatchObject({
      receipts: 0,
      sessionRevision: outcome.parameters.expectedSessionRevision,
      task: { dispatches: [], revision: "1", state: "ready" },
    });
    expect(outcome.retried).toMatchObject({
      delivery: "new",
      task: { revision: "2", state: "active" },
    });
    expect(outcome.replayedWithout).toMatchObject({
      delivery: "duplicate",
      method: "run.ledger.task.dispatch",
    });
  });

  // SEC-04 (D-327, D-340): a Task's brief is turn text like any other, so a
  // leading command the executor declares, in any class, never reaches it.
  it("refuses a brief that names a declared command before recording anything and passes an unknown slash word as text", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const sessionId = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const executors = yield* makeExecutorRegistry(
          swarm.executors.registrations.map((registration) => ({
            ...registration,
            commands: DECLARED_COMMANDS,
          })),
        );
        const run = yield* createRun(swarm, {
          tasks: diamond({
            a: "/compact now",
            e: "/tmp holds the build; clean it.",
          }),
          workspaceId,
        });
        const send = (clientKey: string) =>
          Effect.flatMap(
            dispatchParameters(
              swarm,
              { runId: run.run.id, sessionId },
              clientKey,
            ),
            (parameters) =>
              executeRunLedgerRequest(
                { database: swarm.database, executors, profile: "default" },
                { method: "run.ledger.task.dispatch", parameters },
              ),
          );
        const mutating = yield* Effect.flip(send("a"));
        const after = {
          receipts: yield* turnSendReceipts(swarm),
          task: yield* taskByKey(swarm, run.run.id, "a"),
        };
        const text = expectMethod(yield* send("e"), "run.ledger.task.dispatch");
        return { after, mutating, text };
      }),
    );
    expect(outcome.mutating).toMatchObject({
      code: "session_command_refused",
      message: expect.stringContaining("send it with session.command.send"),
    });
    expect(outcome.after).toMatchObject({
      receipts: 0,
      task: { dispatches: [], revision: "1", state: "ready" },
    });
    expect(outcome.text.turn.input.text).toBe(
      "/tmp holds the build; clean it.",
    );
  });

  it("admits one of two racing dispatches of a Task and one turn for a racing retry", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const sessions = yield* Effect.all([
          startExecutorSession(swarm, { connectionId, workspaceId }),
          startExecutorSession(swarm, { connectionId, workspaceId }),
        ]);
        const run = yield* createRun(swarm, {
          tasks: diamond({ a: `Hold ${HANG_MARKER}` }),
          workspaceId,
        });
        const runId = run.run.id;
        const racing = yield* Effect.forEach(sessions, (sessionId) =>
          dispatchParameters(swarm, { runId, sessionId }),
        );
        const raced = yield* Effect.forEach(
          racing,
          (parameters) => Effect.result(dispatch(swarm, parameters)),
          { concurrency: "unbounded" },
        );
        const winners = raced.flatMap((result) =>
          result._tag === "Success" ? [result.success] : [],
        );
        const losers = raced.flatMap((result) =>
          result._tag === "Failure" ? [result.failure.code] : [],
        );
        const free = sessions.find(
          (sessionId) => sessionId !== winners[0]?.turn.sessionId,
        );
        if (free === undefined) return yield* Effect.die("free Session");
        const retry = yield* dispatchParameters(
          swarm,
          { runId, sessionId: free },
          "e",
        );
        const retried = yield* Effect.all(
          [dispatch(swarm, retry), dispatch(swarm, retry)],
          { concurrency: "unbounded" },
        );
        return {
          a: yield* taskByKey(swarm, runId, "a"),
          losers,
          receipts: yield* turnSendReceipts(swarm),
          retried,
          winners,
        };
      }),
    );
    expect(outcome.winners).toHaveLength(1);
    expect(outcome.losers).toEqual(["run_task_not_ready"]);
    expect(outcome.a.dispatches).toHaveLength(1);
    const [first, second] = outcome.retried;
    expect([first?.delivery, second?.delivery].toSorted()).toEqual([
      "duplicate",
      "new",
    ]);
    expect(first?.dispatch.id).toBe(second?.dispatch.id);
    expect(first?.turn.id).toBe(second?.turn.id);
    expect(outcome.receipts).toBe(2);
  });

  it("rolls the queued turn back when recording the dispatch fails", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const sessionId = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const run = yield* createRun(swarm, { workspaceId });
        const parameters = yield* dispatchParameters(swarm, {
          runId: run.run.id,
          sessionId,
        });
        const side = yield* sideConnection(swarm);
        yield* Effect.sync(() => {
          side.exec(`CREATE TRIGGER test_refuse_dispatch
            BEFORE INSERT ON run_ledger_dispatches
            BEGIN SELECT RAISE(ABORT, 'refused by test'); END`);
        });
        const failed = yield* errorCode(dispatch(swarm, parameters));
        const after = {
          receipts: yield* turnSendReceipts(swarm),
          sessionRevision: yield* sessionRevision(swarm, sessionId),
          task: yield* taskByKey(swarm, run.run.id, "a"),
          turns: yield* Effect.sync(
            () =>
              side
                .prepare(
                  "SELECT COUNT(*) AS turns FROM session_turns WHERE session_id = ?",
                )
                .get(sessionId)?.turns,
          ),
        };
        yield* Effect.sync(() => {
          side.exec("DROP TRIGGER test_refuse_dispatch");
        });
        return {
          after,
          failed,
          parameters,
          retried: yield* dispatch(swarm, parameters),
        };
      }),
    );
    expect(outcome.failed).toBe("storage_failed");
    expect(outcome.after).toEqual({
      receipts: 0,
      sessionRevision: outcome.parameters.expectedSessionRevision,
      task: expect.objectContaining({ dispatches: [], revision: "1" }),
      turns: 0,
    });
    expect(outcome.retried.delivery).toBe("new");
  });

  it("wakes the Session on a retry when the first answer never woke it", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const sessionId = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const run = yield* createRun(swarm, { workspaceId });
        const parameters = yield* dispatchParameters(swarm, {
          runId: run.run.id,
          sessionId,
        });
        const request = {
          method: "run.ledger.task.dispatch" as const,
          parameters,
        };
        // The store commits without the wake the request path adds, as when
        // the Node stops between the commit and the wake.
        const committed = yield* Effect.map(
          swarm.database.runLedger.mutate({
            actorId: "actor_local_user",
            ids: {
              dispatchId: `dispatch_${"0".repeat(32)}`,
              runId: `run_${"0".repeat(32)}`,
              taskIds: [],
            },
            request,
            turnText: (kind, text) =>
              checkTurnText(swarm.executors, kind, text),
          }),
          (result) => expectMethod(result, "run.ledger.task.dispatch"),
        );
        const promptsBefore = [...swarm.prompts];
        const retried = expectMethod(
          yield* ledger(swarm, request),
          "run.ledger.task.dispatch",
        );
        yield* waitAnyTurn(swarm, [retried.turn.id]);
        return {
          committed,
          prompts: [...swarm.prompts],
          promptsBefore,
          retried,
        };
      }),
    );
    expect(outcome.committed.delivery).toBe("new");
    expect(outcome.promptsBefore).toEqual([]);
    expect(outcome.retried.delivery).toBe("duplicate");
    expect(outcome.prompts).toEqual(["Task a."]);
  });
});

describe("Run ledger settlement", () => {
  it("records outcome, Session, turn and evidence and stops a Task after three failed dispatches", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const sessionId = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const run = yield* createRun(swarm, {
          tasks: diamond({ a: `Always ${FAIL_MARKER}` }),
          workspaceId,
        });
        const runId = run.run.id;
        const attempt = Effect.gen(function* () {
          const sent = yield* dispatchKey(swarm, {
            clientKey: "a",
            runId,
            sessionId,
          });
          yield* waitAnyTurn(swarm, [sent.turn.id]);
          const succeededOnFailure = yield* errorCode(
            settle(swarm, {
              commandId: unique("command_settle"),
              evidence: "Claims success.",
              expectedTaskRevision: sent.task.revision,
              outcome: "succeeded",
              runId,
              sessionId,
              taskId: sent.task.id,
            }),
          );
          const commandId = unique("command_settle");
          const parameters = {
            commandId,
            evidence: `Turn ${sent.turn.id} failed.`,
            expectedTaskRevision: sent.task.revision,
            outcome: "failed" as const,
            runId,
            sessionId,
            taskId: sent.task.id,
          };
          const settled = yield* settle(swarm, parameters);
          const replayed = yield* settle(swarm, parameters);
          const reused = yield* errorCode(
            settle(swarm, { ...parameters, evidence: "Another story." }),
          );
          return {
            replayed,
            reused,
            settled,
            succeededOnFailure,
            turnId: sent.turn.id,
          };
        });
        const attempts = [yield* attempt, yield* attempt, yield* attempt];
        const a = yield* taskByKey(swarm, runId, "a");
        const side = yield* sideConnection(swarm);
        // The Task row and the journal revision of the Task never drift.
        const revisionDrift = yield* Effect.sync(() =>
          side
            .prepare(
              `SELECT t.task_id FROM run_ledger_tasks t
               JOIN aggregate_revisions r
                 ON r.aggregate_type = ? AND r.aggregate_id = t.task_id
               WHERE t.run_id = ? AND r.revision != t.revision`,
            )
            .all(RUN_LEDGER_TASK_AGGREGATE_TYPE, runId),
        );
        const journaledTasks = yield* Effect.sync(
          () =>
            side
              .prepare(
                `SELECT COUNT(*) AS tasks FROM aggregate_revisions
                 WHERE aggregate_type = ? AND aggregate_id IN
                   (SELECT task_id FROM run_ledger_tasks WHERE run_id = ?)`,
              )
              .get(RUN_LEDGER_TASK_AGGREGATE_TYPE, runId)?.tasks,
        );
        return {
          a,
          attempts,
          fourth: yield* errorCode(
            dispatchKey(swarm, { clientKey: "a", runId, sessionId }),
          ),
          journaledTasks,
          notActive: yield* errorCode(
            settle(swarm, {
              commandId: unique("command_settle"),
              evidence: "Nothing to settle.",
              expectedTaskRevision: a.revision,
              outcome: "failed",
              runId,
              sessionId,
              taskId: a.id,
            }),
          ),
          revisionDrift,
          shown: expectMethod(
            yield* ledger(swarm, {
              method: "run.ledger.task.show",
              parameters: { runId, taskId: a.id },
            }),
            "run.ledger.task.show",
          ),
        };
      }),
    );
    const [first, second, third] = outcome.attempts;
    expect(first?.succeededOnFailure).toBe("storage_conflict");
    expect(first?.settled.task).toMatchObject({
      failedDispatches: 1,
      revision: "3",
      state: "ready",
    });
    expect(first?.replayed.delivery).toBe("duplicate");
    expect(first?.replayed.task.revision).toBe("3");
    expect(first?.reused).toBe("storage_conflict");
    expect(second?.settled.task.state).toBe("ready");
    expect(third?.settled.task).toMatchObject({
      failedDispatches: 3,
      revision: "7",
      state: "stopped",
    });
    expect(outcome.fourth).toBe("run_task_not_ready");
    expect(outcome.revisionDrift).toEqual([]);
    expect(outcome.journaledTasks).toBe(5);
    expect(outcome.notActive).toBe("run_task_not_active");
    expect(outcome.shown.task.dispatches).toEqual(
      outcome.attempts.map((attempt, index): unknown =>
        expect.objectContaining({
          evidence: `Turn ${attempt.turnId} failed.`,
          ordinal: index + 1,
          settledTurnId: attempt.turnId,
          state: "failed",
          turnId: attempt.turnId,
        }),
      ),
    );
    expect(outcome.shown.task.objective).toBe(`Always ${FAIL_MARKER}`);
  });

  it("settles on a later turn of the dispatch Session and rejects another Session's", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { connectionId, workspaceId } = yield* setUp(swarm);
        const [sessionId, otherSessionId] = yield* Effect.all([
          startExecutorSession(swarm, { connectionId, workspaceId }),
          startExecutorSession(swarm, { connectionId, workspaceId }),
        ]);
        const run = yield* createRun(swarm, { workspaceId });
        const sent = yield* dispatchKey(swarm, {
          clientKey: "a",
          runId: run.run.id,
          sessionId,
        });
        const followUp = yield* turnRequest(swarm, {
          method: "turn.send",
          parameters: {
            commandId: unique("command_turn"),
            expectedRevision: yield* sessionRevision(swarm, sessionId),
            input: { text: "Also run the tests.", type: "text" },
            sessionId,
          },
        });
        if (followUp.method !== "turn.send") throw new Error("turn.send");
        yield* waitAnyTurn(swarm, [followUp.turn.id]);
        yield* waitAnyTurn(swarm, [sent.turn.id]);
        const base = {
          evidence: "Built and tested.",
          expectedTaskRevision: sent.task.revision,
          outcome: "succeeded" as const,
          runId: run.run.id,
          taskId: sent.task.id,
        };
        return {
          otherSession: yield* errorCode(
            settle(swarm, {
              ...base,
              commandId: unique("command_settle"),
              sessionId: otherSessionId,
            }),
          ),
          settled: yield* settle(swarm, {
            ...base,
            commandId: unique("command_settle"),
            sessionId,
            turnId: followUp.turn.id,
          }),
        };
      }),
    );
    expect(outcome.otherSession).toBe("storage_conflict");
    expect(outcome.settled.task.state).toBe("succeeded");
    expect(outcome.settled.task.dispatches.at(-1)).toMatchObject({
      evidence: "Built and tested.",
      state: "succeeded",
    });
    expect(outcome.settled.task.dispatches.at(-1)?.settledTurnId).not.toBe(
      outcome.settled.task.dispatches.at(-1)?.turnId,
    );
  });
});
