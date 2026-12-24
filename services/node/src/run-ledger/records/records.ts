import type { DatabaseSync } from "node:sqlite";

import {
  MAX_RUN_LEDGER_FAILED_DISPATCHES,
  RUN_LEDGER_SCHEMA_VERSION,
  type RunLedgerDispatch,
  type RunLedgerRun,
  type RunLedgerTask,
  type RunLedgerTaskSummary,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

const runRowSchema = Schema.Struct({
  createdAt: Schema.String,
  runId: Schema.String,
  sequence: Schema.Number,
  workspaceId: Schema.String,
});
const taskRowSchema = Schema.Struct({
  clientKey: Schema.String,
  createdAt: Schema.String,
  objective: Schema.String,
  revision: Schema.Number,
  runId: Schema.String,
  taskId: Schema.String,
  updatedAt: Schema.String,
});
const dependencyRowSchema = Schema.Struct({
  dependencyTaskId: Schema.String,
  taskId: Schema.String,
});
const dispatchRowSchema = Schema.Struct({
  createdAt: Schema.String,
  dispatchId: Schema.String,
  evidence: Schema.NullOr(Schema.String),
  ordinal: Schema.Number,
  sessionId: Schema.String,
  settledTurnId: Schema.NullOr(Schema.String),
  state: Schema.Literals(["active", "succeeded", "failed"]),
  taskId: Schema.String,
  turnId: Schema.String,
  updatedAt: Schema.String,
});

export type RunRow = typeof runRowSchema.Type;
export type TaskRow = typeof taskRowSchema.Type;
type DispatchRow = typeof dispatchRowSchema.Type;

const decodeRows = <TRow>(
  schema: Schema.Codec<TRow>,
  rows: readonly unknown[],
): readonly TRow[] => {
  const decode = Schema.decodeUnknownSync(schema);
  return rows.map((row) => decode(row));
};

/** Everything a Run ledger read or mutation derives its state from. */
export type LedgerRecords = {
  readonly dependencies: ReadonlyMap<string, readonly string[]>;
  readonly dispatches: ReadonlyMap<string, readonly DispatchRow[]>;
  readonly run: RunRow;
  readonly tasks: readonly TaskRow[];
};

const runNotFound = () =>
  makeNodeRuntimeError("resource_not_found", "The Run ledger was not found.");

export const readRunRow = (database: DatabaseSync, runId: string): RunRow => {
  const row = database
    .prepare(
      `SELECT run_id AS runId, workspace_id AS workspaceId,
         created_at AS createdAt, sequence
       FROM run_ledgers WHERE run_id = ?`,
    )
    .get(runId);
  if (row === undefined) throw runNotFound();
  return Schema.decodeUnknownSync(runRowSchema)(row);
};

const groupBy = <TRow extends { readonly taskId: string }, TValue>(
  rows: readonly TRow[],
  value: (row: TRow) => TValue,
): ReadonlyMap<string, readonly TValue[]> =>
  rows.reduce((groups, row) => {
    groups.set(row.taskId, [...(groups.get(row.taskId) ?? []), value(row)]);
    return groups;
  }, new Map<string, TValue[]>());

const readTaskRows = (database: DatabaseSync, runId: string) =>
  decodeRows(
    taskRowSchema,
    database
      .prepare(
        `SELECT task_id AS taskId, run_id AS runId, client_key AS clientKey,
           objective, revision, created_at AS createdAt, updated_at AS updatedAt
         FROM run_ledger_tasks WHERE run_id = ? ORDER BY sequence`,
      )
      .all(runId),
  );

const readDependencyRows = (database: DatabaseSync, runId: string) =>
  decodeRows(
    dependencyRowSchema,
    database
      .prepare(
        `SELECT task_id AS taskId, dependency_task_id AS dependencyTaskId
         FROM run_ledger_task_dependencies WHERE run_id = ?
         ORDER BY task_id, position`,
      )
      .all(runId),
  );

const readDispatchRows = (database: DatabaseSync, runId: string) =>
  decodeRows(
    dispatchRowSchema,
    database
      .prepare(
        `SELECT dispatch_id AS dispatchId, task_id AS taskId, ordinal,
           session_id AS sessionId, turn_id AS turnId, state,
           settled_turn_id AS settledTurnId, evidence,
           created_at AS createdAt, updated_at AS updatedAt
         FROM run_ledger_dispatches WHERE run_id = ?
         ORDER BY task_id, ordinal`,
      )
      .all(runId),
  );

/** The whole Run as stored; reads derive every state from it. */
export const readLedgerRecords = (
  database: DatabaseSync,
  runId: string,
): LedgerRecords => ({
  dependencies: groupBy(
    readDependencyRows(database, runId),
    (row) => row.dependencyTaskId,
  ),
  dispatches: groupBy(readDispatchRows(database, runId), (row) => row),
  run: readRunRow(database, runId),
  tasks: readTaskRows(database, runId),
});

type TaskState = RunLedgerTaskSummary["state"];

/** What the Task's own dispatches decide, before its dependencies count. */
const dispatchedState = (
  dispatches: readonly DispatchRow[],
): TaskState | undefined => {
  const last = dispatches.at(-1);
  if (last?.state === "active") return "active";
  if (last?.state === "succeeded") return "succeeded";
  const failed = dispatches.filter((row) => row.state === "failed").length;
  return failed >= MAX_RUN_LEDGER_FAILED_DISPATCHES ? "stopped" : undefined;
};

/**
 * One source of truth: a Task is ready when its dispatches leave it open and
 * every dependency succeeded; nothing stores the state.
 */
export const deriveTaskStates = (
  records: LedgerRecords,
): ReadonlyMap<string, TaskState> => {
  const own = new Map(
    records.tasks.map((task) => [
      task.taskId,
      dispatchedState(records.dispatches.get(task.taskId) ?? []),
    ]),
  );
  return new Map(
    records.tasks.map((task): readonly [string, TaskState] => {
      const decided = own.get(task.taskId);
      if (decided !== undefined) return [task.taskId, decided];
      const unblocked = (records.dependencies.get(task.taskId) ?? []).every(
        (dependency) => own.get(dependency) === "succeeded",
      );
      return [task.taskId, unblocked ? "ready" : "blocked"];
    }),
  );
};

const dispatchSummary = (
  row: DispatchRow,
): RunLedgerTaskSummary["dispatches"][number] => ({
  createdAt: row.createdAt,
  id: row.dispatchId,
  ordinal: row.ordinal,
  sessionId: row.sessionId,
  ...(row.settledTurnId === null ? {} : { settledTurnId: row.settledTurnId }),
  state: row.state,
  turnId: row.turnId,
  updatedAt: row.updatedAt,
});

const fullDispatch = (row: DispatchRow): RunLedgerDispatch => ({
  ...dispatchSummary(row),
  ...(row.evidence === null ? {} : { evidence: row.evidence }),
});

const requireTask = (records: LedgerRecords, taskId: string): TaskRow => {
  const task = records.tasks.find((candidate) => candidate.taskId === taskId);
  if (task === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Task is not part of that Run ledger.",
    );
  return task;
};

const summaryFields = (
  records: LedgerRecords,
  states: ReadonlyMap<string, TaskState>,
  task: TaskRow,
) => {
  const dispatches = records.dispatches.get(task.taskId) ?? [];
  return {
    clientKey: task.clientKey,
    createdAt: task.createdAt,
    dependencyTaskIds: [...(records.dependencies.get(task.taskId) ?? [])],
    failedDispatches: dispatches.filter((row) => row.state === "failed").length,
    id: task.taskId,
    revision: String(task.revision),
    runId: task.runId,
    schemaVersion: RUN_LEDGER_SCHEMA_VERSION,
    state: states.get(task.taskId) ?? "blocked",
    updatedAt: task.updatedAt,
  };
};

export const projectTaskSummaries = (
  records: LedgerRecords,
): readonly RunLedgerTaskSummary[] => {
  const states = deriveTaskStates(records);
  return records.tasks.map((task) => ({
    ...summaryFields(records, states, task),
    dispatches: (records.dispatches.get(task.taskId) ?? []).map(
      dispatchSummary,
    ),
  }));
};

export const projectTask = (
  records: LedgerRecords,
  taskId: string,
): RunLedgerTask => {
  const task = requireTask(records, taskId);
  return {
    ...summaryFields(records, deriveTaskStates(records), task),
    dispatches: (records.dispatches.get(task.taskId) ?? []).map(fullDispatch),
    objective: task.objective,
  };
};

/** Succeeded when every Task did; blocked when nothing is ready or active. */
const runState = (
  counts: RunLedgerRun["taskCounts"],
  total: number,
): RunLedgerRun["state"] => {
  if (counts.succeeded === total) return "succeeded";
  if (counts.ready === 0 && counts.active === 0) return "blocked";
  return "open";
};

export const projectRun = (records: LedgerRecords): RunLedgerRun => {
  const counts = { active: 0, blocked: 0, ready: 0, stopped: 0, succeeded: 0 };
  deriveTaskStates(records).forEach((state) => {
    counts[state] += 1;
  });
  return {
    createdAt: records.run.createdAt,
    id: records.run.runId,
    schemaVersion: RUN_LEDGER_SCHEMA_VERSION,
    state: runState(counts, records.tasks.length),
    taskCounts: counts,
    workspaceId: records.run.workspaceId,
  };
};

/** Each Task's derived state in one Run, for a reader outside the ledger such as the board. */
export const readRunTaskStates = (
  database: DatabaseSync,
  runId: string,
): ReadonlyMap<string, TaskState> =>
  deriveTaskStates(readLedgerRecords(database, runId));
