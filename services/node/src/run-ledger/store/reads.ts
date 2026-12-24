import type { DatabaseSync } from "node:sqlite";

import {
  type RunLedgerListParameters,
  type RunLedgerListResult,
  runLedgerListResultSchema,
  type RunLedgerTaskListParameters,
  type RunLedgerTaskListResult,
  runLedgerTaskListResultSchema,
  type RunLedgerTaskShowParameters,
  type RunLedgerTaskShowResult,
  runLedgerTaskShowResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  projectRun,
  projectTask,
  projectTaskSummaries,
  readLedgerRecords,
} from "../records/index.js";

const pageRowSchema = Schema.Struct({
  runId: Schema.String,
  sequence: Schema.Number,
});

const cursorSequence = (afterCursor: string | undefined): number => {
  if (afterCursor === undefined) return 0;
  if (!/^(?:0|[1-9]\d{0,15})$/u.test(afterCursor))
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Run ledger cursor is not one this Node issued.",
    );
  return Number(afterCursor);
};

/** A Workspace's Runs, oldest first, each with its derived state and counts. */
export const listRunLedgers = (
  database: DatabaseSync,
  parameters: RunLedgerListParameters,
): RunLedgerListResult => {
  const rows = database
    .prepare(
      `SELECT run_id AS runId, sequence FROM run_ledgers
       WHERE workspace_id = ? AND sequence > ?
       ORDER BY sequence LIMIT ?`,
    )
    .all(
      parameters.workspaceId,
      cursorSequence(parameters.afterCursor),
      parameters.limit + 1,
    )
    .map((row) => Schema.decodeUnknownSync(pageRowSchema)(row));
  const page = rows.slice(0, parameters.limit);
  const last = page.at(-1);
  return runLedgerListResultSchema.parse({
    items: page.map((row) =>
      projectRun(readLedgerRecords(database, row.runId)),
    ),
    method: "run.ledger.list",
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextCursor: String(last.sequence) }
      : {}),
  });
};

/** The coordinator's whole state for one Run: every Task, or the ready ones. */
export const listRunLedgerTasks = (
  database: DatabaseSync,
  parameters: RunLedgerTaskListParameters,
): RunLedgerTaskListResult => {
  const records = readLedgerRecords(database, parameters.runId);
  const tasks = projectTaskSummaries(records);
  return runLedgerTaskListResultSchema.parse({
    items:
      parameters.ready === true
        ? tasks.filter((task) => task.state === "ready")
        : tasks,
    method: "run.ledger.task.list",
    run: projectRun(records),
  });
};

export const showRunLedgerTask = (
  database: DatabaseSync,
  parameters: RunLedgerTaskShowParameters,
): RunLedgerTaskShowResult =>
  runLedgerTaskShowResultSchema.parse({
    method: "run.ledger.task.show",
    task: projectTask(
      readLedgerRecords(database, parameters.runId),
      parameters.taskId,
    ),
  });
