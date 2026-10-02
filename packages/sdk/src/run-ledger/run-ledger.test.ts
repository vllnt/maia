import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-02T12:00:00.000Z";
const run = {
  createdAt: at,
  id: "run_01",
  schemaVersion: "maia.run-ledger/v1",
  state: "open",
  taskCounts: { active: 0, blocked: 1, ready: 1, stopped: 0, succeeded: 0 },
  workspaceId: "workspace_01",
} as const;
const readyTask = {
  clientKey: "build",
  createdAt: at,
  dependencyTaskIds: [],
  dispatches: [],
  failedDispatches: 0,
  id: "task_01",
  revision: "1",
  runId: "run_01",
  schemaVersion: "maia.run-ledger/v1",
  state: "ready",
  updatedAt: at,
} as const;
const blockedTask = {
  ...readyTask,
  clientKey: "test",
  dependencyTaskIds: ["task_01"],
  id: "task_02",
  state: "blocked",
} as const;
const dispatch = {
  createdAt: at,
  id: "dispatch_01",
  ordinal: 1,
  sessionId: "session_01",
  state: "active",
  turnId: "turn_01",
  updatedAt: at,
} as const;
const receipt = ({
  commandId,
  method,
  revision,
  target,
}: {
  readonly commandId: string;
  readonly method: string;
  readonly revision: string;
  readonly target: { readonly id: string; readonly type: string };
}) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});

const createInput = {
  commandId: "command_create",
  tasks: [
    { clientKey: "build", dependsOn: [], objective: "Build it." },
    { clientKey: "test", dependsOn: ["build"], objective: "Test it." },
  ],
  workspaceId: "workspace_01",
};
const created = {
  commandId: createInput.commandId,
  delivery: "new",
  method: "run.ledger.create",
  receipt: receipt({
    commandId: createInput.commandId,
    method: "run.ledger.create",
    revision: "1",
    target: { id: "run_01", type: "run_ledger" },
  }),
  run,
  tasks: [readyTask, blockedTask],
};
const dispatchInput = {
  commandId: "command_dispatch",
  expectedSessionRevision: "3",
  expectedTaskRevision: "1",
  runId: "run_01",
  sessionId: "session_01",
  taskId: "task_01",
};
const dispatched = {
  commandId: dispatchInput.commandId,
  delivery: "new",
  dispatch,
  method: "run.ledger.task.dispatch",
  receipt: receipt({
    commandId: dispatchInput.commandId,
    method: "run.ledger.task.dispatch",
    revision: "2",
    target: { id: "task_01", type: "run_ledger_task" },
  }),
  task: {
    ...readyTask,
    dispatches: [dispatch],
    revision: "2",
    state: "active",
  },
  turn: {
    createdAt: at,
    id: "turn_01",
    input: { text: "Build it.", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_01",
    sessionRevision: "4",
    state: "queued",
    updatedAt: at,
  },
};
const settleInput = {
  commandId: "command_settle",
  evidence: "Built; 12 tests pass.",
  expectedTaskRevision: "2",
  outcome: "succeeded",
  runId: "run_01",
  sessionId: "session_01",
  taskId: "task_01",
} as const;
const settledTask = {
  ...readyTask,
  dispatches: [
    {
      ...dispatch,
      evidence: settleInput.evidence,
      settledTurnId: "turn_01",
      state: "succeeded",
    },
  ],
  objective: "Build it.",
  revision: "3",
  state: "succeeded",
};
const settled = {
  commandId: settleInput.commandId,
  delivery: "new",
  method: "run.ledger.task.settle",
  receipt: receipt({
    commandId: settleInput.commandId,
    method: "run.ledger.task.settle",
    revision: "3",
    target: { id: "task_01", type: "run_ledger_task" },
  }),
  task: settledTask,
};
const listed = { items: [run], method: "run.ledger.list" };
const tasksListed = {
  items: [readyTask],
  method: "run.ledger.task.list",
  run,
};
const shown = { method: "run.ledger.task.show", task: settledTask };

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };
const isOutcomeUnknown = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "outcome_unknown";
const isInvalidResponse = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "invalid_response";

void test("Run ledger SDK maps six operations losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(created, seen).createRunLedger(createInput, options),
    created,
  );
  assert.deepEqual(
    await clientFor(listed, seen).listRunLedgers(
      { limit: 10, workspaceId: "workspace_01" },
      options,
    ),
    listed,
  );
  assert.deepEqual(
    await clientFor(tasksListed, seen).listRunLedgerTasks(
      { ready: true, runId: "run_01" },
      options,
    ),
    tasksListed,
  );
  assert.deepEqual(
    await clientFor(dispatched, seen).dispatchRunLedgerTask(
      dispatchInput,
      options,
    ),
    dispatched,
  );
  assert.deepEqual(
    await clientFor(settled, seen).settleRunLedgerTask(settleInput, options),
    settled,
  );
  assert.deepEqual(
    await clientFor(shown, seen).showRunLedgerTask(
      { runId: "run_01", taskId: "task_01" },
      options,
    ),
    shown,
  );
  assert.deepEqual(seen, [
    { method: "run.ledger.create", parameters: createInput },
    {
      method: "run.ledger.list",
      parameters: { limit: 10, workspaceId: "workspace_01" },
    },
    {
      method: "run.ledger.task.list",
      parameters: { ready: true, runId: "run_01" },
    },
    { method: "run.ledger.task.dispatch", parameters: dispatchInput },
    { method: "run.ledger.task.settle", parameters: settleInput },
    {
      method: "run.ledger.task.show",
      parameters: { runId: "run_01", taskId: "task_01" },
    },
  ]);
});

void test("Run ledger SDK treats a mismatched mutation echo as an unknown outcome", async () => {
  await assert.rejects(
    clientFor(created).createRunLedger(
      { ...createInput, workspaceId: "workspace_02" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(dispatched).dispatchRunLedgerTask(
      { ...dispatchInput, sessionId: "session_02" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(dispatched).dispatchRunLedgerTask(
      { ...dispatchInput, expectedTaskRevision: "2" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(settled).settleRunLedgerTask(
      { ...settleInput, outcome: "failed" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(settled).settleRunLedgerTask(
      { ...settleInput, evidence: "Other evidence." },
      options,
    ),
    isOutcomeUnknown,
  );
});

void test("Run ledger SDK rejects reads that do not answer the request", async () => {
  await assert.rejects(
    clientFor({ ...tasksListed, items: [blockedTask] }).listRunLedgerTasks(
      { ready: true, runId: "run_01" },
      options,
    ),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(tasksListed).listRunLedgerTasks({ runId: "run_02" }, options),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(listed).listRunLedgers(
      { limit: 10, workspaceId: "workspace_02" },
      options,
    ),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(shown).showRunLedgerTask(
      { runId: "run_01", taskId: "task_02" },
      options,
    ),
    isInvalidResponse,
  );
});
