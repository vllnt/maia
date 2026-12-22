import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  EXECUTION_WORKTREE_SCHEMA_VERSION,
  type ExecutionWorktreeCheckpoint,
  type ExecutionWorktreeCheckpointCreateParameters,
  executionWorktreeCheckpointCreateParametersSchema,
  type ExecutionWorktreeCheckpointCreateResult,
  executionWorktreeCheckpointCreateResultSchema,
  type ExecutionWorktreeCheckpointOperation,
  executionWorktreeCheckpointOperationSchema,
  type ExecutionWorktreeCheckpointShowResult,
  executionWorktreeCheckpointShowResultSchema,
  MAX_EXECUTION_WORKTREE_CHECKPOINT_BYTES,
} from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import {
  acquireExecutionOperationLease,
  readExecutionInstanceRevision,
  releaseExecutionOperationLease,
  transitionExecutionOperation,
} from "./placement-database-operations/index.js";

const ACTOR_ID = "actor_local_user";
const INSTANCE_AGGREGATE = "execution_instance";
const MAX_IN_FLIGHT_CHECKPOINTS = 128;
const nullValue: null = JSON.parse("null");

const newId = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const operationRowSchema = Schema.Struct({
  checkpointId: Schema.NullOr(Schema.String),
  commandId: Schema.String,
  failure: Schema.NullOr(Schema.String),
  id: Schema.String,
  instanceId: Schema.String,
  instanceRevision: Schema.BigInt,
  repositoryId: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
  workspaceId: Schema.String,
});
const decodeOperationRow = Schema.decodeUnknownSync(operationRowSchema);
const preparedPayloadSchema = Schema.Struct({ operationId: Schema.String });
const decodePreparedPayload = Schema.decodeUnknownSync(preparedPayloadSchema);
const checkpointRowSchema = Schema.Struct({
  byteLength: Schema.BigInt,
  contentDigest: Schema.String,
  createdAt: Schema.String,
  id: Schema.String,
  instanceId: Schema.String,
  repositoryId: Schema.String,
  sourceRevision: Schema.String,
  workspaceId: Schema.String,
});
const decodeCheckpointRow = Schema.decodeUnknownSync(checkpointRowSchema);
const launchRowSchema = Schema.Struct({
  dirty: Schema.BigInt,
  gitCommonDevice: Schema.String,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.String,
  gitDirectory: Schema.String,
  gitDirectoryDevice: Schema.String,
  gitDirectoryInode: Schema.String,
  headRevision: Schema.String,
  repositoryId: Schema.String,
  rootDevice: Schema.String,
  rootInode: Schema.String,
  rootPath: Schema.String,
  workspaceId: Schema.String,
});
const decodeLaunchRow = Schema.decodeUnknownSync(launchRowSchema);

const operationSelect = `SELECT operation_id AS id, command_id AS commandId,
 instance_id AS instanceId, instance_revision AS instanceRevision,
 workspace_id AS workspaceId, repository_id AS repositoryId,
 checkpoint_id AS checkpointId, state, failure_reason AS failure, revision
 FROM execution_worktree_checkpoint_operations`;

const operationProjection = (row: typeof operationRowSchema.Type): unknown => {
  const common = {
    commandId: row.commandId,
    id: row.id,
    instanceId: row.instanceId,
    instanceRevision: row.instanceRevision.toString(),
    repositoryId: row.repositoryId,
    revision: row.revision.toString(),
    schemaVersion: EXECUTION_WORKTREE_SCHEMA_VERSION,
    state: row.state,
    workspaceId: row.workspaceId,
  };
  if (row.state === "succeeded")
    return { ...common, checkpointId: row.checkpointId };
  return row.state === "failed" ? { ...common, failure: row.failure } : common;
};

export const readExecutionWorktreeCheckpointOperation = (
  database: DatabaseSync,
  operationId: string,
): ExecutionWorktreeCheckpointOperation => {
  const row = statementWithBigInts(
    database,
    `${operationSelect} WHERE operation_id = ?`,
  ).get(operationId);
  if (row !== undefined)
    return executionWorktreeCheckpointOperationSchema.parse(
      operationProjection(decodeOperationRow(row)),
    );
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The worktree checkpoint operation was not found.",
  );
};

const checkpointFromRow = (
  value: ReturnType<typeof decodeCheckpointRow>,
): ExecutionWorktreeCheckpoint => ({
  byteLength: Number(value.byteLength),
  contentDigest: value.contentDigest,
  createdAt: value.createdAt,
  id: value.id,
  instanceId: value.instanceId,
  kind: "clean-git",
  repositoryId: value.repositoryId,
  revision: "1",
  schemaVersion: EXECUTION_WORKTREE_SCHEMA_VERSION,
  sourceRevision: value.sourceRevision,
  workspaceId: value.workspaceId,
});

export const readExecutionWorktreeCheckpoint = (
  database: DatabaseSync,
  checkpointId: string,
): ExecutionWorktreeCheckpoint => {
  const row = statementWithBigInts(
    database,
    `SELECT checkpoint_id AS id, instance_id AS instanceId,
     workspace_id AS workspaceId, repository_id AS repositoryId,
     source_revision AS sourceRevision, content_digest AS contentDigest,
     byte_length AS byteLength, created_at AS createdAt
     FROM execution_worktree_checkpoints WHERE checkpoint_id = ?`,
  ).get(checkpointId);
  if (row !== undefined) return checkpointFromRow(decodeCheckpointRow(row));
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The worktree checkpoint was not found.",
  );
};

export const showExecutionWorktreeCheckpoint = (
  database: DatabaseSync,
  checkpointId: string,
): ExecutionWorktreeCheckpointShowResult =>
  executionWorktreeCheckpointShowResultSchema.parse({
    checkpoint: readExecutionWorktreeCheckpoint(database, checkpointId),
    method: "execution.checkpoint.show",
  });

const operationIdFromCommand = (result: PersistedCommandResult): string => {
  try {
    return decodePreparedPayload(JSON.parse(result.resultJson)).operationId;
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted worktree checkpoint receipt is invalid.",
    );
  }
};

const checkpointResultFromCommand = (
  database: DatabaseSync,
  commandId: string,
  result: PersistedCommandResult,
): ExecutionWorktreeCheckpointCreateResult => {
  const operation = readExecutionWorktreeCheckpointOperation(
    database,
    operationIdFromCommand(result),
  );
  return executionWorktreeCheckpointCreateResultSchema.parse({
    ...(operation.state === "succeeded"
      ? {
          checkpoint: readExecutionWorktreeCheckpoint(
            database,
            operation.checkpointId,
          ),
        }
      : {}),
    delivery: result.duplicate ? "duplicate" : "new",
    method: "execution.checkpoint.create",
    operation,
    receipt: commandReceiptFromPersisted(commandId, result),
  });
};

const readCheckpointIdentity = (database: DatabaseSync, instanceId: string) => {
  const row = statementWithBigInts(
    database,
    `SELECT identity.workspace_id AS workspaceId,
     identity.repository_id AS repositoryId, identity.root_path AS rootPath,
     identity.root_device AS rootDevice, identity.root_inode AS rootInode,
     identity.git_directory AS gitDirectory,
     identity.git_directory_device AS gitDirectoryDevice,
     identity.git_directory_inode AS gitDirectoryInode,
     identity.git_common_directory AS gitCommonDirectory,
     identity.git_common_device AS gitCommonDevice,
     identity.git_common_inode AS gitCommonInode,
     identity.head_revision AS headRevision, identity.dirty
     FROM execution_worktree_identities AS identity
     JOIN execution_instances AS instance
       ON instance.instance_id = identity.instance_id
     WHERE identity.instance_id = ? AND identity.lifecycle_state = 'ready'
       AND instance.profile_id = 'execution_profile_local_worktree'`,
  ).get(instanceId);
  if (row !== undefined) return decodeLaunchRow(row);
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree checkpoint identity is unavailable.",
  );
};

const incrementInstanceForCheckpoint = (
  database: DatabaseSync,
  parameters: ExecutionWorktreeCheckpointCreateParameters,
  recordedAt: string,
): void => {
  const result = database
    .prepare(
      `UPDATE execution_instances SET revision = revision + 1, updated_at = ?
       WHERE instance_id = ? AND revision = ?
         AND profile_id = 'execution_profile_local_worktree'`,
    )
    .run(
      recordedAt,
      parameters.instanceId,
      BigInt(parameters.expectedInstanceRevision),
    );
  if (result.changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree instance changed before checkpoint preparation.",
    true,
  );
};

type PreparedCheckpointWrite = {
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly identity: ReturnType<typeof decodeLaunchRow>;
  readonly instanceId: string;
  readonly instanceRevision: string;
  readonly operationId: string;
  readonly recordedAt: string;
};

const insertPreparedCheckpoint = (input: PreparedCheckpointWrite): void => {
  acquireExecutionOperationLease({
    database: input.database,
    instanceId: input.instanceId,
    kind: "worktree-checkpoint",
    operationId: input.operationId,
    recordedAt: input.recordedAt,
  });
  input.database
    .prepare(
      `INSERT INTO execution_worktree_checkpoint_operations(
        operation_id, command_id, instance_id, instance_revision,
        workspace_id, repository_id, checkpoint_id, state, failure_reason,
        revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'prepared', NULL, 1, ?, ?)`,
    )
    .run(
      input.operationId,
      input.commandId,
      input.instanceId,
      BigInt(input.instanceRevision),
      input.identity.workspaceId,
      input.identity.repositoryId,
      input.recordedAt,
      input.recordedAt,
    );
};

const checkpointCommand = (input: {
  readonly operationId: string;
  readonly parameters: ExecutionWorktreeCheckpointCreateParameters;
  readonly requestDigest: string;
}) => ({
  actorId: ACTOR_ID,
  aggregateId: input.parameters.instanceId,
  aggregateType: INSTANCE_AGGREGATE,
  commandId: input.parameters.commandId,
  eventPayloadJson: JSON.stringify({ operationId: input.operationId }),
  eventType: "execution.worktree.checkpoint.prepared",
  expectedRevision: BigInt(input.parameters.expectedInstanceRevision),
  method: "execution.checkpoint.create",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ operationId: input.operationId }),
  targetId: input.parameters.instanceId,
  targetType: INSTANCE_AGGREGATE,
});

type PrepareCheckpointInput = {
  readonly parameters: ExecutionWorktreeCheckpointCreateParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const replayCheckpoint = (
  database: DatabaseSync,
  parameters: ExecutionWorktreeCheckpointCreateParameters,
  requestDigest: string,
): ExecutionWorktreeCheckpointCreateResult | undefined => {
  const existing = findPersistedCommand(database, {
    actorId: ACTOR_ID,
    commandId: parameters.commandId,
    method: "execution.checkpoint.create",
    requestDigest,
  });
  return existing === undefined
    ? undefined
    : checkpointResultFromCommand(database, parameters.commandId, existing);
};

const commitPreparedCheckpoint = (
  database: DatabaseSync,
  input: PrepareCheckpointInput,
  parameters: ExecutionWorktreeCheckpointCreateParameters,
): PersistedCommandResult => {
  const identity = readCheckpointIdentity(database, parameters.instanceId);
  const operationId = newId("operation");
  return commitCommandWithReceiptMutation({
    database,
    input: checkpointCommand({
      operationId,
      parameters,
      requestDigest: input.requestDigest,
    }),
    mutateAfterReceipt: (receipt) => {
      incrementInstanceForCheckpoint(database, parameters, input.recordedAt);
      insertPreparedCheckpoint({
        commandId: parameters.commandId,
        database,
        identity,
        instanceId: parameters.instanceId,
        instanceRevision: receipt.aggregateRevision,
        operationId,
        recordedAt: input.recordedAt,
      });
    },
    receiptId: newId("receipt"),
    recordedAt: input.recordedAt,
  });
};

export const prepareExecutionWorktreeCheckpoint = (
  database: DatabaseSync,
  rawInput: PrepareCheckpointInput,
): ExecutionWorktreeCheckpointCreateResult => {
  const parameters = executionWorktreeCheckpointCreateParametersSchema.parse(
    rawInput.parameters,
  );
  const replay = replayCheckpoint(database, parameters, rawInput.requestDigest);
  if (replay !== undefined) return replay;
  const result = commitPreparedCheckpoint(database, rawInput, parameters);
  return checkpointResultFromCommand(database, parameters.commandId, result);
};

export type ExecutionWorktreeCheckpointLaunch = {
  readonly dirty: boolean;
  readonly gitCommonDirectory: string;
  readonly gitCommonDirectoryIdentity: {
    readonly device: bigint;
    readonly inode: bigint;
  };
  readonly gitDirectory: string;
  readonly gitDirectoryIdentity: {
    readonly device: bigint;
    readonly inode: bigint;
  };
  readonly operation: ExecutionWorktreeCheckpointOperation;
  readonly rootIdentity: { readonly device: bigint; readonly inode: bigint };
  readonly rootPath: string;
  readonly sourceRevision: string;
};

const checkpointLaunch = (
  database: DatabaseSync,
  operation: ExecutionWorktreeCheckpointOperation,
): ExecutionWorktreeCheckpointLaunch => {
  const identity = readCheckpointIdentity(database, operation.instanceId);
  return {
    dirty: identity.dirty === 1n,
    gitCommonDirectory: identity.gitCommonDirectory,
    gitCommonDirectoryIdentity: {
      device: BigInt(identity.gitCommonDevice),
      inode: BigInt(identity.gitCommonInode),
    },
    gitDirectory: identity.gitDirectory,
    gitDirectoryIdentity: {
      device: BigInt(identity.gitDirectoryDevice),
      inode: BigInt(identity.gitDirectoryInode),
    },
    operation,
    rootIdentity: {
      device: BigInt(identity.rootDevice),
      inode: BigInt(identity.rootInode),
    },
    rootPath: identity.rootPath,
    sourceRevision: identity.headRevision,
  };
};

const markCheckpointRunning = (
  database: DatabaseSync,
  operationId: string,
  recordedAt: string,
): void => {
  const result = database
    .prepare(
      `UPDATE execution_worktree_checkpoint_operations
       SET state = 'running', revision = revision + 1, updated_at = ?
       WHERE operation_id = ? AND state = 'prepared'`,
    )
    .run(recordedAt, operationId);
  if (result.changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree checkpoint was already claimed.",
    true,
  );
};

export type ExecutionWorktreeCheckpointClaim =
  | {
      readonly kind: "claimed";
      readonly launch: ExecutionWorktreeCheckpointLaunch;
    }
  | {
      readonly kind: "not-dispatchable";
      readonly operation: ExecutionWorktreeCheckpointOperation;
    };

const claimedCheckpoint = (
  database: DatabaseSync,
  operationId: string,
): ExecutionWorktreeCheckpointClaim => ({
  kind: "claimed",
  launch: checkpointLaunch(
    database,
    readExecutionWorktreeCheckpointOperation(database, operationId),
  ),
});

export const claimPreparedExecutionWorktreeCheckpoint = (
  database: DatabaseSync,
  operationId: string,
  recordedAt: string,
): ExecutionWorktreeCheckpointClaim => {
  const current = readExecutionWorktreeCheckpointOperation(
    database,
    operationId,
  );
  if (current.state !== "prepared")
    return { kind: "not-dispatchable", operation: current };
  const mutate = (): void => {
    markCheckpointRunning(database, operationId, recordedAt);
  };
  transitionExecutionOperation({
    commandId: current.commandId,
    database,
    eventType: "execution.worktree.checkpoint.running",
    instanceId: current.instanceId,
    instanceRevision: readExecutionInstanceRevision(
      database,
      current.instanceId,
    ),
    mutate,
    operationId,
    recordedAt,
  });
  return claimedCheckpoint(database, operationId);
};

export type ExecutionWorktreeCheckpointSettlement =
  | {
      readonly byteLength: number;
      readonly contentDigest: `sha256:${string}`;
      readonly sourceRevision: string;
      readonly state: "succeeded";
    }
  | {
      readonly failure:
        "checkpoint_too_large" | "identity_changed" | "worktree_dirty";
      readonly state: "failed";
    }
  | { readonly state: "outcome_unknown" };

type SuccessfulCheckpointWrite = {
  readonly current: ExecutionWorktreeCheckpointOperation;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly settlement: Extract<
    ExecutionWorktreeCheckpointSettlement,
    { readonly state: "succeeded" }
  >;
};

const requireCheckpointByteLength = (byteLength: number): void => {
  if (
    Number.isSafeInteger(byteLength) &&
    byteLength >= 0 &&
    byteLength <= MAX_EXECUTION_WORKTREE_CHECKPOINT_BYTES
  )
    return;
  throw makeNodeRuntimeError(
    "frame_too_large",
    "The worktree checkpoint exceeds its persisted byte bound.",
  );
};

const requireCheckpointSource = (input: SuccessfulCheckpointWrite): void => {
  const identity = readCheckpointIdentity(
    input.database,
    input.current.instanceId,
  );
  if (
    identity.dirty === 0n &&
    identity.headRevision === input.settlement.sourceRevision
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree changed before checkpoint settlement.",
    true,
  );
};

const insertCheckpoint = (input: SuccessfulCheckpointWrite): string => {
  requireCheckpointByteLength(input.settlement.byteLength);
  requireCheckpointSource(input);
  const checkpointId = newId("checkpoint");
  input.database
    .prepare(
      `INSERT INTO execution_worktree_checkpoints(
        checkpoint_id, operation_id, instance_id, workspace_id, repository_id,
        source_revision, checkpoint_kind, content_digest, byte_length,
        revision, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'clean-git', ?, ?, 1, ?)`,
    )
    .run(
      checkpointId,
      input.current.id,
      input.current.instanceId,
      input.current.workspaceId,
      input.current.repositoryId,
      input.settlement.sourceRevision,
      input.settlement.contentDigest,
      input.settlement.byteLength,
      input.recordedAt,
    );
  return checkpointId;
};

type CheckpointSettlementWrite = {
  readonly checkpointId?: string;
  readonly current: ExecutionWorktreeCheckpointOperation;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly settlement: ExecutionWorktreeCheckpointSettlement;
};

const releaseCheckpointLease = (input: CheckpointSettlementWrite): void => {
  releaseExecutionOperationLease({
    database: input.database,
    instanceId: input.current.instanceId,
    kind: "worktree-checkpoint",
    operationId: input.current.id,
  });
};

const writeCheckpointSettlement = (input: CheckpointSettlementWrite): void => {
  const failure =
    input.settlement.state === "failed" ? input.settlement.failure : nullValue;
  const result = input.database
    .prepare(
      `UPDATE execution_worktree_checkpoint_operations SET state = ?,
       failure_reason = ?, checkpoint_id = ?, revision = revision + 1,
       updated_at = ? WHERE operation_id = ? AND state = 'running'`,
    )
    .run(
      input.settlement.state,
      failure,
      input.checkpointId ?? nullValue,
      input.recordedAt,
      input.current.id,
    );
  if (result.changes !== 1)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The worktree checkpoint changed before settlement.",
      true,
    );
  releaseCheckpointLease(input);
};

type SettleCheckpointInput = {
  readonly operationId: string;
  readonly recordedAt: string;
  readonly settlement: ExecutionWorktreeCheckpointSettlement;
};

const settleCheckpointMutation = (
  database: DatabaseSync,
  current: ExecutionWorktreeCheckpointOperation,
  input: SettleCheckpointInput,
): void => {
  const checkpointId =
    input.settlement.state === "succeeded"
      ? insertCheckpoint({
          current,
          database,
          recordedAt: input.recordedAt,
          settlement: input.settlement,
        })
      : undefined;
  writeCheckpointSettlement({
    ...(checkpointId === undefined ? {} : { checkpointId }),
    current,
    database,
    recordedAt: input.recordedAt,
    settlement: input.settlement,
  });
};

export const settleExecutionWorktreeCheckpoint = (
  database: DatabaseSync,
  input: SettleCheckpointInput,
): ExecutionWorktreeCheckpointOperation => {
  const current = readExecutionWorktreeCheckpointOperation(
    database,
    input.operationId,
  );
  if (current.state !== "running") return current;
  transitionExecutionOperation({
    commandId: current.commandId,
    database,
    eventType: `execution.worktree.checkpoint.${input.settlement.state}`,
    instanceId: current.instanceId,
    instanceRevision: readExecutionInstanceRevision(
      database,
      current.instanceId,
    ),
    mutate: () => {
      settleCheckpointMutation(database, current, input);
    },
    operationId: current.id,
    recordedAt: input.recordedAt,
  });
  return readExecutionWorktreeCheckpointOperation(database, input.operationId);
};

export const reconcileRunningExecutionWorktreeCheckpoints = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const rows = database
    .prepare(
      `SELECT operation_id AS operationId
       FROM execution_worktree_checkpoint_operations WHERE state = 'running'
       ORDER BY sequence LIMIT ?`,
    )
    .all(MAX_IN_FLIGHT_CHECKPOINTS + 1);
  if (rows.length > MAX_IN_FLIGHT_CHECKPOINTS)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The in-flight worktree checkpoint count exceeds its bound.",
    );
  rows.forEach((row) => {
    const operationId = Schema.decodeUnknownSync(
      Schema.Struct({ operationId: Schema.String }),
    )(row).operationId;
    settleExecutionWorktreeCheckpoint(database, {
      operationId,
      recordedAt,
      settlement: { state: "outcome_unknown" },
    });
  });
  return rows.length;
};
