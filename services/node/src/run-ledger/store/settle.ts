import type { DatabaseSync } from "node:sqlite";

import { RUN_LEDGER_TASK_AGGREGATE_TYPE } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type LedgerRecords,
  projectTask,
  readLedgerRecords,
} from "../records/index.js";

import type { RunLedgerMutationRequest, RunLedgerResult } from "./contract.js";
import {
  advanceTask,
  commitLedgerCommand,
  requireLedgerTask,
  requireTaskRevision,
  type RunLedgerMutationContext,
  transactCommand,
} from "./journal.js";

type SettleRequest = Extract<
  RunLedgerMutationRequest,
  { readonly method: "run.ledger.task.settle" }
>;
type ActiveDispatch = NonNullable<
  ReturnType<LedgerRecords["dispatches"]["get"]>
>[number];

const turnRowSchema = Schema.Struct({
  sequence: Schema.Number,
  sessionId: Schema.String,
  state: Schema.String,
});

const readTurnRow = (database: DatabaseSync, turnId: string) => {
  const row = database
    .prepare(
      `SELECT session_id AS sessionId, state, sequence
       FROM session_turns WHERE turn_id = ?`,
    )
    .get(turnId);
  if (row === undefined)
    throw makeNodeRuntimeError("resource_not_found", "The turn was not found.");
  return Schema.decodeUnknownSync(turnRowSchema)(row);
};

const PENDING_TURN_STATES = new Set(["dispatching", "queued", "running"]);

const requireOwnTurn = (
  database: DatabaseSync,
  dispatch: ActiveDispatch,
  turnId: string,
) => {
  const settled = readTurnRow(database, turnId);
  const origin = readTurnRow(database, dispatch.turnId);
  if (
    settled.sessionId !== dispatch.sessionId ||
    settled.sequence < origin.sequence
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The settled turn must be the dispatched turn or a later turn of its Session.",
    );
  return settled;
};

/** The settled turn: the dispatched one or a later turn of the same Session. */
const requireSettledTurn = (
  database: DatabaseSync,
  dispatch: ActiveDispatch,
  request: SettleRequest,
): string => {
  const turnId = request.parameters.turnId ?? dispatch.turnId;
  const settled = requireOwnTurn(database, dispatch, turnId);
  if (PENDING_TURN_STATES.has(settled.state))
    throw makeNodeRuntimeError(
      "run_turn_unsettled",
      `The turn is ${settled.state}; wait for it to settle first.`,
      true,
    );
  if (
    request.parameters.outcome === "succeeded" &&
    settled.state !== "completed"
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      `A succeeded settlement needs a completed turn; the turn is ${settled.state}.`,
    );
  return turnId;
};

const requireActiveDispatch = (
  records: LedgerRecords,
  request: SettleRequest,
): ActiveDispatch => {
  const task = requireLedgerTask(records, request.parameters.taskId);
  const last = (records.dispatches.get(task.taskId) ?? []).at(-1);
  if (last?.state !== "active")
    throw makeNodeRuntimeError(
      "run_task_not_active",
      "The Task has no active dispatch to settle.",
    );
  requireTaskRevision(task, request.parameters.expectedTaskRevision);
  if (last.sessionId !== request.parameters.sessionId)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The active dispatch runs on another Session.",
    );
  return last;
};

const recordOutcome = (
  context: RunLedgerMutationContext,
  request: SettleRequest,
  input: { readonly dispatchId: string; readonly settledTurnId: string },
): void => {
  context.database
    .prepare(
      `UPDATE run_ledger_dispatches
       SET state = ?, settled_turn_id = ?, evidence = ?, updated_at = ?
       WHERE dispatch_id = ? AND state = 'active'`,
    )
    .run(
      request.parameters.outcome,
      input.settledTurnId,
      request.parameters.evidence,
      context.now,
      input.dispatchId,
    );
};

const commitSettlement = (
  context: RunLedgerMutationContext,
  request: SettleRequest,
  input: { readonly dispatch: ActiveDispatch; readonly settledTurnId: string },
): RunLedgerResult => {
  const { outcome, runId, taskId } = request.parameters;
  const task = projectTask(readLedgerRecords(context.database, runId), taskId);
  return commitLedgerCommand(context, {
    aggregateId: taskId,
    aggregateType: RUN_LEDGER_TASK_AGGREGATE_TYPE,
    eventPayloadJson: JSON.stringify({
      dispatchId: input.dispatch.dispatchId,
      ordinal: input.dispatch.ordinal,
      outcome,
      runId,
      settledTurnId: input.settledTurnId,
      state: task.state,
      taskId,
    }),
    eventType: "run.ledger.task.settled",
    request,
    resultJson: JSON.stringify({ task }),
  });
};

/**
 * One transaction records the outcome, the settled turn and the evidence on
 * the active dispatch and its receipt; the third failure stops the Task.
 */
export const settleRunLedgerTask = (
  context: RunLedgerMutationContext,
  request: SettleRequest,
): RunLedgerResult =>
  transactCommand(context, request, () => {
    const records = readLedgerRecords(
      context.database,
      request.parameters.runId,
    );
    const dispatch = requireActiveDispatch(records, request);
    const settledTurnId = requireSettledTurn(
      context.database,
      dispatch,
      request,
    );
    recordOutcome(context, request, {
      dispatchId: dispatch.dispatchId,
      settledTurnId,
    });
    advanceTask(context, requireLedgerTask(records, request.parameters.taskId));
    return commitSettlement(context, request, { dispatch, settledTurnId });
  });
