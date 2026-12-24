import type { DatabaseSync } from "node:sqlite";

import { RUN_LEDGER_TASK_AGGREGATE_TYPE, type Turn } from "@maiaos/protocol";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { readSession } from "../../session/storage/index.js";
import {
  type CheckedTurnText,
  queueTurnInCurrentTransaction,
  turnSendRequestDigest,
} from "../../session/turn/storage/index.js";
import {
  deriveTaskStates,
  type LedgerRecords,
  projectTaskSummaries,
  readLedgerRecords,
  type TaskRow,
} from "../records/index.js";

import {
  dispatchTurnCommandId,
  type RunLedgerMutationRequest,
  type RunLedgerResult,
} from "./contract.js";
import {
  advanceTask,
  commitLedgerCommand,
  requireLedgerTask,
  requireTaskRevision,
  type RunLedgerMutationContext,
  transactCommand,
} from "./journal.js";

type DispatchRequest = Extract<
  RunLedgerMutationRequest,
  { readonly method: "run.ledger.task.dispatch" }
>;

/** A Task's brief as turn text for the Session's executor, or the declared-command refusal. */
export type TurnTextGuard = (
  executorKind: string,
  text: string,
) => CheckedTurnText | NodeRuntimeError;

const requireReadyTask = (
  records: LedgerRecords,
  request: DispatchRequest,
): TaskRow => {
  const task = requireLedgerTask(records, request.parameters.taskId);
  const state = deriveTaskStates(records).get(task.taskId) ?? "blocked";
  if (state !== "ready")
    throw makeNodeRuntimeError(
      "run_task_not_ready",
      `The Task is ${state}; a dispatch needs a ready Task.`,
    );
  requireTaskRevision(task, request.parameters.expectedTaskRevision);
  return task;
};

/** Executor Sessions of the Run's Workspace, one active dispatch each; the executor's kind. */
const requireDispatchSession = (
  database: DatabaseSync,
  sessionId: string,
  workspaceId: string,
): string => {
  const session = readSession(database, sessionId);
  if (session.executor === undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "A Run ledger dispatches to codex-cli and claude-code Sessions alone.",
    );
  if (session.workspaceId !== workspaceId)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session runs in another Workspace than the Run ledger.",
    );
  const busy = database
    .prepare(
      `SELECT dispatch_id AS dispatchId FROM run_ledger_dispatches
       WHERE session_id = ? AND state = 'active'`,
    )
    .get(sessionId);
  if (busy !== undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session already holds an active Run ledger dispatch.",
      true,
    );
  return session.executor.kind;
};

/** The Task's brief becomes the turn, with a command id derived from the dispatch. */
const queueTaskTurn = (
  context: RunLedgerMutationContext,
  request: DispatchRequest,
  brief: CheckedTurnText,
): Turn => {
  const parameters = {
    commandId: dispatchTurnCommandId(request.parameters.commandId),
    expectedRevision: request.parameters.expectedSessionRevision,
    input: { text: brief, type: "text" as const },
    sessionId: request.parameters.sessionId,
  };
  return queueTurnInCurrentTransaction(
    context.database,
    {
      actorId: context.identity.actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    context.now,
  );
};

/** The Task's brief as the Session executor's turn text; a declared command refuses the dispatch. */
const checkedBrief = (
  turnText: TurnTextGuard,
  executorKind: string,
  task: TaskRow,
): CheckedTurnText => {
  const brief = turnText(executorKind, task.objective);
  if (typeof brief !== "string") throw brief;
  return brief;
};

type DispatchRecord = {
  readonly dispatchId: string;
  readonly ordinal: number;
  readonly turn: Turn;
};

const insertDispatch = (
  context: RunLedgerMutationContext,
  request: DispatchRequest,
  record: DispatchRecord,
): void => {
  const { runId, sessionId, taskId } = request.parameters;
  context.database
    .prepare(
      `INSERT INTO run_ledger_dispatches(
         dispatch_id, run_id, task_id, ordinal, session_id, turn_id, state,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    )
    .run(
      record.dispatchId,
      runId,
      taskId,
      record.ordinal,
      sessionId,
      record.turn.id,
      context.now,
      context.now,
    );
};

const commitDispatch = (
  context: RunLedgerMutationContext,
  request: DispatchRequest,
  record: DispatchRecord,
): RunLedgerResult => {
  const { runId, sessionId, taskId } = request.parameters;
  const summary = projectTaskSummaries(
    readLedgerRecords(context.database, runId),
  ).find((candidate) => candidate.id === taskId);
  return commitLedgerCommand(context, {
    aggregateId: taskId,
    aggregateType: RUN_LEDGER_TASK_AGGREGATE_TYPE,
    eventPayloadJson: JSON.stringify({
      dispatchId: record.dispatchId,
      ordinal: record.ordinal,
      runId,
      sessionId,
      taskId,
      turnId: record.turn.id,
    }),
    eventType: "run.ledger.task.dispatched",
    request,
    resultJson: JSON.stringify({
      dispatch: summary?.dispatches.at(-1),
      task: summary,
      turn: record.turn,
    }),
  });
};

/**
 * One transaction checks the Task is ready at its revision, queues its
 * brief as a turn on the Session (with its own turn.send receipt), and
 * records the dispatch and its receipt.
 */
export const dispatchRunLedgerTask = (
  context: RunLedgerMutationContext,
  request: DispatchRequest,
  {
    dispatchId,
    turnText,
  }: { readonly dispatchId: string; readonly turnText: TurnTextGuard },
): RunLedgerResult =>
  transactCommand(context, request, () => {
    const { runId, sessionId } = request.parameters;
    const records = readLedgerRecords(context.database, runId);
    const task = requireReadyTask(records, request);
    const brief = checkedBrief(
      turnText,
      requireDispatchSession(
        context.database,
        sessionId,
        records.run.workspaceId,
      ),
      task,
    );
    const record = {
      dispatchId,
      ordinal: 1 + (records.dispatches.get(task.taskId) ?? []).length,
      turn: queueTaskTurn(context, request, brief),
    };
    insertDispatch(context, request, record);
    advanceTask(context, task);
    return commitDispatch(context, request, record);
  });
