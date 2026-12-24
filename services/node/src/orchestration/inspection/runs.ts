import { Buffer } from "node:buffer";

import {
  MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES,
  MAX_ORCHESTRATION_LIST_RESULT_BYTES,
  type OrchestrationDispatchShowParameters,
  orchestrationDispatchShowParametersSchema,
  type OrchestrationDispatchShowResult,
  orchestrationDispatchShowResultSchema,
  type OrchestrationRunListParameters,
  orchestrationRunListParametersSchema,
  type OrchestrationRunListResult,
  orchestrationRunListResultSchema,
  type OrchestrationRunShowResult,
  orchestrationRunShowResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  decodeDispatchRow,
  dispatchFromRow,
  type DispatchRow,
  type OrchestrationDatabase,
  readOrchestrationAggregate,
  readRunRow,
  runFromRow,
  runRowSchema,
  statementWithBigInts,
} from "../storage/index.js";

export const showOrchestrationRun = (
  database: OrchestrationDatabase,
  runId: string,
): OrchestrationRunShowResult =>
  orchestrationRunShowResultSchema.parse({
    aggregate: readOrchestrationAggregate(database, runId),
    method: "run.show",
  });

const listedRunRowSchema = Schema.Struct({
  ...runRowSchema.fields,
  sequence: Schema.BigInt,
});

const decodeListedRunRow = Schema.decodeUnknownSync(listedRunRowSchema);

const requireExistingWorkspace = (
  database: OrchestrationDatabase,
  workspaceId: string,
): void => {
  const row = database
    .prepare("SELECT workspace_id AS id FROM workspaces WHERE workspace_id = ?")
    .get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
};

const encodedRunListResult = (
  items: ReturnType<typeof runFromRow>[],
  nextCursor: string | undefined,
): OrchestrationRunListResult => {
  const result = orchestrationRunListResultSchema.parse({
    items,
    method: "run.list",
    ...(nextCursor === undefined ? {} : { nextCursor }),
  });
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") >
    MAX_ORCHESTRATION_LIST_RESULT_BYTES
  ) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The orchestration Run list result exceeds the encoded bound.",
    );
  }
  return result;
};

const readWorkspaceRunPage = (
  database: OrchestrationDatabase,
  parameters: OrchestrationRunListParameters,
) =>
  statementWithBigInts(
    database,
    `SELECT sequence, run_id AS id, workspace_id AS workspaceId,
      terminal_id AS terminalId, root_task_id AS rootTaskId,
      dispatch_task_id AS dispatchTaskId,
      coordinator_actor_id AS coordinatorActorId,
      coordinator_epoch AS coordinatorEpoch, state, revision,
      message_content_bytes AS messageContentBytes,
      created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_runs
     WHERE workspace_id = ? AND sequence > ?
     ORDER BY sequence LIMIT ?`,
  )
    .all(
      parameters.workspaceId,
      BigInt(parameters.afterCursor),
      parameters.limit + 1,
    )
    .map((row) => decodeListedRunRow(row));

export const listOrchestrationRuns = (
  database: OrchestrationDatabase,
  rawParameters: OrchestrationRunListParameters,
): OrchestrationRunListResult => {
  const parameters = orchestrationRunListParametersSchema.parse(rawParameters);
  requireExistingWorkspace(database, parameters.workspaceId);
  const rows = readWorkspaceRunPage(database, parameters);
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  return encodedRunListResult(
    visible.map(runFromRow),
    rows.length > parameters.limit && last !== undefined
      ? last.sequence.toString()
      : undefined,
  );
};

const readDispatchShowRow = (
  database: OrchestrationDatabase,
  runId: string,
): DispatchRow => {
  const row = statementWithBigInts(
    database,
    `SELECT dispatch_id AS id, run_id AS runId, task_id AS taskId,
      attempt_id AS attemptId, terminal_id AS terminalId, state,
      failure_code AS failureCode, failure_platform AS failurePlatform,
      revision, created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_dispatches WHERE run_id = ?`,
  ).get(runId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The orchestration Dispatch was not found.",
    );
  }
  return decodeDispatchRow(row);
};

export const encodedOrchestrationDispatchShowResult = (
  input: unknown,
): OrchestrationDispatchShowResult => {
  if (
    Buffer.byteLength(JSON.stringify(input), "utf8") >
    MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES
  ) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The orchestration Dispatch show result exceeds the encoded bound.",
    );
  }
  const result = orchestrationDispatchShowResultSchema.parse(input);
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") >
    MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES
  ) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The orchestration Dispatch show result exceeds the encoded bound.",
    );
  }
  return result;
};

export const showOrchestrationDispatch = (
  database: OrchestrationDatabase,
  rawParameters: OrchestrationDispatchShowParameters,
): OrchestrationDispatchShowResult => {
  const parameters =
    orchestrationDispatchShowParametersSchema.parse(rawParameters);
  readRunRow(database, parameters.runId);
  return encodedOrchestrationDispatchShowResult({
    dispatch: dispatchFromRow(readDispatchShowRow(database, parameters.runId)),
    method: "run.dispatch.show",
    runId: parameters.runId,
  });
};
