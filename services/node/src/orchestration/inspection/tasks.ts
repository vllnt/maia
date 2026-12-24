import { Buffer } from "node:buffer";

import {
  MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES,
  MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES,
  ORCHESTRATION_SCHEMA_VERSION,
  type OrchestrationTask,
  type OrchestrationTaskListParameters,
  orchestrationTaskListParametersSchema,
  type OrchestrationTaskListResult,
  orchestrationTaskListResultSchema,
  type OrchestrationTaskShowParameters,
  orchestrationTaskShowParametersSchema,
  type OrchestrationTaskShowResult,
  orchestrationTaskShowResultSchema,
  type OrchestrationTaskSummary,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  decodeTaskDependencyRow,
  decodeTaskRow,
  type OrchestrationDatabase,
  readRunRow,
  statementWithBigInts,
  type TaskRow,
} from "../storage/index.js";

const listedTaskRowSchema = Schema.Struct({
  clientKey: Schema.String,
  createdAt: Schema.String,
  id: Schema.String,
  revision: Schema.BigInt,
  runId: Schema.String,
  sequence: Schema.BigInt,
  state: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
});

const decodeListedTaskRow = Schema.decodeUnknownSync(listedTaskRowSchema);

export const encodedOrchestrationTaskListResult = (
  input: unknown,
): OrchestrationTaskListResult => {
  if (
    Buffer.byteLength(JSON.stringify(input), "utf8") >
    MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES
  ) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The orchestration Task list result exceeds the encoded bound.",
    );
  }
  const result = orchestrationTaskListResultSchema.parse(input);
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") >
    MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES
  ) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The orchestration Task list result exceeds the encoded bound.",
    );
  }
  return result;
};

const readRunTaskPage = (
  database: OrchestrationDatabase,
  parameters: OrchestrationTaskListParameters,
) =>
  statementWithBigInts(
    database,
    `SELECT task_id AS id, run_id AS runId, client_key AS clientKey,
      workspace_id AS workspaceId, state, revision,
      created_at AS createdAt, updated_at AS updatedAt, sequence
     FROM orchestration_tasks
     WHERE run_id = ? AND sequence > ?
     ORDER BY sequence
     LIMIT ?`,
  )
    .all(parameters.runId, BigInt(parameters.afterCursor), parameters.limit + 1)
    .map((row) => decodeListedTaskRow(row));

const readDependencyTaskIdsForTasks = (
  database: OrchestrationDatabase,
  runId: string,
  taskIds: readonly string[],
): ReadonlyMap<string, readonly string[]> => {
  if (taskIds.length === 0) return new Map();
  const placeholders = taskIds.map(() => "?").join(", ");
  const rows = database
    .prepare(
      `SELECT d.task_id AS taskId, d.dependency_task_id AS dependencyTaskId
       FROM orchestration_task_dependencies d
       WHERE d.run_id = ? AND d.task_id IN (${placeholders})
       ORDER BY d.task_id, d.position`,
    )
    .all(runId, ...taskIds)
    .map((row) => decodeTaskDependencyRow(row));
  return rows.reduce<Map<string, string[]>>((grouped, row) => {
    const dependencyTaskIds = grouped.get(row.taskId) ?? [];
    dependencyTaskIds.push(row.dependencyTaskId);
    grouped.set(row.taskId, dependencyTaskIds);
    return grouped;
  }, new Map());
};

const taskSummaryFromRow = (
  task: typeof listedTaskRowSchema.Type,
  dependencyTaskIdsByTask: ReadonlyMap<string, readonly string[]>,
): OrchestrationTaskSummary => ({
  clientKey: task.clientKey,
  createdAt: task.createdAt,
  dependencyTaskIds: dependencyTaskIdsByTask.get(task.id) ?? [],
  id: task.id,
  revision: task.revision.toString(),
  runId: task.runId,
  schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
  state: task.state as OrchestrationTaskSummary["state"],
  updatedAt: task.updatedAt,
  workspaceId: task.workspaceId,
});

export const listOrchestrationTasks = (
  database: OrchestrationDatabase,
  rawParameters: OrchestrationTaskListParameters,
): OrchestrationTaskListResult => {
  const parameters = orchestrationTaskListParametersSchema.parse(rawParameters);
  readRunRow(database, parameters.runId);
  const rows = readRunTaskPage(database, parameters);
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  const dependencies = readDependencyTaskIdsForTasks(
    database,
    parameters.runId,
    visible.map((item) => item.id),
  );
  return encodedOrchestrationTaskListResult({
    items: visible.map((row) => taskSummaryFromRow(row, dependencies)),
    method: "run.task.list",
    runId: parameters.runId,
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextCursor: last.sequence.toString() }
      : {}),
  });
};

const readRunTaskRow = (
  database: OrchestrationDatabase,
  parameters: OrchestrationTaskShowParameters,
): TaskRow => {
  const row = statementWithBigInts(
    database,
    `SELECT task_id AS id, run_id AS runId, client_key AS clientKey,
      workspace_id AS workspaceId, objective, state, revision,
      created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_tasks
     WHERE run_id = ? AND task_id = ?`,
  ).get(parameters.runId, parameters.taskId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The orchestration Task was not found.",
    );
  }
  return decodeTaskRow(row);
};

const taskFromShownRow = (
  task: TaskRow,
  dependencyTaskIds: readonly string[],
): OrchestrationTask => ({
  clientKey: task.clientKey,
  createdAt: task.createdAt,
  dependencyTaskIds,
  id: task.id,
  objective: task.objective,
  revision: task.revision.toString(),
  runId: task.runId,
  schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
  state: task.state as OrchestrationTask["state"],
  updatedAt: task.updatedAt,
  workspaceId: task.workspaceId,
});

export const encodedOrchestrationTaskShowResult = (
  input: unknown,
): OrchestrationTaskShowResult => {
  if (
    Buffer.byteLength(JSON.stringify(input), "utf8") >
    MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES
  ) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The orchestration Task show result exceeds the encoded bound.",
    );
  }
  const result = orchestrationTaskShowResultSchema.parse(input);
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") >
    MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES
  ) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The orchestration Task show result exceeds the encoded bound.",
    );
  }
  return result;
};

export const showOrchestrationTask = (
  database: OrchestrationDatabase,
  rawParameters: OrchestrationTaskShowParameters,
): OrchestrationTaskShowResult => {
  const parameters = orchestrationTaskShowParametersSchema.parse(rawParameters);
  readRunRow(database, parameters.runId);
  const row = readRunTaskRow(database, parameters);
  const dependencies = readDependencyTaskIdsForTasks(
    database,
    parameters.runId,
    [parameters.taskId],
  );
  return encodedOrchestrationTaskShowResult({
    method: "run.task.show",
    runId: parameters.runId,
    task: taskFromShownRow(row, dependencies.get(parameters.taskId) ?? []),
    taskId: parameters.taskId,
  });
};
