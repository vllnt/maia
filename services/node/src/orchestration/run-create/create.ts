import {
  inspectOrchestrationRunCreateAdmission,
  type OrchestrationRunCreateParameters,
  orchestrationRunCreateParametersSchema,
  type OrchestrationRunCreateResult,
  orchestrationRunCreateResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { requireAdmission } from "../../hold/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  commandBase,
  id,
  ORCHESTRATION_RUN_AGGREGATE_TYPE,
  type OrchestrationDatabase,
  publishMessage,
  readCommandPointer,
  readOrchestrationAggregate,
  readOrchestrationDelivery,
  requireLocalCoordinatorActor,
} from "../storage/index.js";

import { insertRunRecords, type RunRecordInput } from "./records.js";

const runCreateResultFromCommand = (
  database: OrchestrationDatabase,
  commandId: string,
  result: PersistedCommandResult,
): OrchestrationRunCreateResult => {
  const pointer = readCommandPointer(result);
  if (pointer.deliveryId === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Run creation Delivery pointer is missing.",
    );
  }
  return orchestrationRunCreateResultSchema.parse({
    aggregate: readOrchestrationAggregate(database, pointer.runId),
    delivery: result.duplicate ? "duplicate" : "new",
    initialDelivery: readOrchestrationDelivery(database, pointer.deliveryId),
    method: "run.create",
    receipt: commandReceiptFromPersisted(commandId, result),
  });
};

type RunCreateInput = {
  readonly actorId: string;
  readonly parameters: OrchestrationRunCreateParameters;
  readonly requestDigest: string;
};

type RunCreation = {
  readonly attemptId: string;
  readonly dispatchId: string;
  readonly initialDeliveryId: string;
  readonly runId: string;
  readonly taskIds: ReadonlyMap<string, string>;
};

const makeRunCreation = (
  parameters: OrchestrationRunCreateParameters,
): RunCreation => ({
  attemptId: id("attempt"),
  dispatchId: id("dispatch"),
  initialDeliveryId: id("delivery"),
  runId: id("run"),
  taskIds: new Map(
    parameters.graph.tasks.map((task) => [task.clientKey, id("task")]),
  ),
});

const makeRunCreateCommand = (
  input: RunCreateInput,
  parameters: OrchestrationRunCreateParameters,
  creation: RunCreation,
): PersistedCommand =>
  commandBase({
    actorId: input.actorId,
    aggregateId: creation.runId,
    aggregateType: ORCHESTRATION_RUN_AGGREGATE_TYPE,
    commandId: parameters.commandId,
    eventPayload: {
      dispatchId: creation.dispatchId,
      taskCount: parameters.graph.tasks.length,
      terminalId: parameters.terminalId,
      workspaceId: parameters.workspaceId,
    },
    eventType: "run.created",
    expectedRevision: 0n,
    method: "run.create",
    pointer: {
      deliveryId: creation.initialDeliveryId,
      runId: creation.runId,
    },
    requestDigest: input.requestDigest,
  });

const workspaceProjectSchema = Schema.Struct({ projectId: Schema.String });

/** A held or archived Project admits no new Run dispatch. */
const requireRunAdmission = (
  database: OrchestrationDatabase,
  workspaceId: string,
): void => {
  const row = database
    .prepare(
      "SELECT project_id AS projectId FROM workspaces WHERE workspace_id = ?",
    )
    .get(workspaceId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  requireAdmission(database, {
    projectId: Schema.decodeUnknownSync(workspaceProjectSchema)(row).projectId,
  });
};

const mutateRunCreation = (input: RunRecordInput): void => {
  requireRunAdmission(input.database, input.parameters.workspaceId);
  insertRunRecords(input);
  const dispatchTask = input.parameters.graph.tasks.find(
    (task) => task.clientKey === input.parameters.graph.dispatchTaskKey,
  );
  if (dispatchTask === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The admitted Dispatch Task is missing.",
    );
  }
  publishMessage(
    input.database,
    {
      body: dispatchTask.objective,
      deliveryId: input.initialDeliveryId,
      owner: { id: input.dispatchId, kind: "dispatch" },
      runId: input.runId,
      subject: "Dispatch ready",
      type: "dispatch",
    },
    input.recordedAt,
  );
};

type CommitRunCreationInput = {
  readonly database: OrchestrationDatabase;
  readonly input: RunCreateInput;
  readonly parameters: OrchestrationRunCreateParameters;
  readonly recordedAt: string;
};

const commitRunCreation = (
  commit: CommitRunCreationInput,
): OrchestrationRunCreateResult => {
  const creation = makeRunCreation(commit.parameters);
  const mutationInput = { ...commit, ...creation };
  const result = commitCommandWithMutation({
    database: commit.database,
    input: makeRunCreateCommand(commit.input, commit.parameters, creation),
    mutate: () => {
      mutateRunCreation(mutationInput);
      readOrchestrationAggregate(commit.database, creation.runId);
    },
    recordedAt: commit.recordedAt,
  });
  return runCreateResultFromCommand(
    commit.database,
    commit.parameters.commandId,
    result,
  );
};

export const createOrchestrationRun = (
  database: OrchestrationDatabase,
  input: RunCreateInput,
  recordedAt: string,
): OrchestrationRunCreateResult => {
  requireLocalCoordinatorActor(input.actorId);
  const parameters = orchestrationRunCreateParametersSchema.parse(
    input.parameters,
  );
  inspectOrchestrationRunCreateAdmission(parameters);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "run.create",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return runCreateResultFromCommand(database, parameters.commandId, existing);
  }
  return commitRunCreation({ database, input, parameters, recordedAt });
};
