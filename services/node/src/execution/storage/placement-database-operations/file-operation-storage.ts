import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  EXECUTION_SCHEMA_VERSION,
  type ExecutionFileReadOperation,
  executionFileReadOperationSchema,
  type ExecutionFileReadParameters,
  executionFileReadParametersSchema,
  type ExecutionFileReadResult,
  executionFileReadResultSchema,
  MAX_EXECUTION_FILE_READ_BYTES,
} from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";

import {
  acquireExecutionOperationLease,
  readExecutionInstanceRevision,
  releaseExecutionOperationLease,
  transitionExecutionOperation,
} from "./operation-storage.js";

const LOCAL_USER_ACTOR_ID = "actor_local_user";
const EXECUTION_INSTANCE_AGGREGATE = "execution_instance";
const nullValue: null = JSON.parse("null");

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const operationRowSchema = Schema.Struct({
  byteLength: Schema.NullOr(Schema.BigInt),
  bytesBase64: Schema.NullOr(Schema.String),
  commandId: Schema.String,
  contentDigest: Schema.NullOr(Schema.String),
  failure: Schema.NullOr(Schema.String),
  id: Schema.String,
  instanceId: Schema.String,
  instanceRevision: Schema.BigInt,
  revision: Schema.BigInt,
  state: Schema.String,
});
const decodeOperationRow = Schema.decodeUnknownSync(operationRowSchema);
const preparedPayloadSchema = Schema.Struct({ operationId: Schema.String });
const decodePreparedPayload = Schema.decodeUnknownSync(preparedPayloadSchema);
const launchRowSchema = Schema.Struct({ relativePath: Schema.String });
const decodeLaunchRow = Schema.decodeUnknownSync(launchRowSchema);

const operationProjection = (
  value: ReturnType<typeof decodeOperationRow>,
): unknown => {
  const common = {
    commandId: value.commandId,
    id: value.id,
    instanceId: value.instanceId,
    instanceRevision: value.instanceRevision.toString(),
    revision: value.revision.toString(),
    schemaVersion: EXECUTION_SCHEMA_VERSION,
    state: value.state,
  };
  if (value.state === "succeeded") {
    return {
      ...common,
      byteLength: Number(value.byteLength),
      bytesBase64: value.bytesBase64,
      contentDigest: value.contentDigest,
    };
  }
  return value.state === "failed"
    ? { ...common, failure: value.failure }
    : common;
};

const toOperation = (row: unknown): ExecutionFileReadOperation =>
  executionFileReadOperationSchema.parse(
    operationProjection(decodeOperationRow(row)),
  );

const selectOperationById = (
  database: DatabaseSync,
  operationId: string,
): unknown =>
  statementWithBigInts(
    database,
    `SELECT operation_id AS id, instance_id AS instanceId,
      command_id AS commandId, state, failure_reason AS failure,
      bytes_base64 AS bytesBase64, byte_length AS byteLength,
      content_digest AS contentDigest, instance_revision AS instanceRevision,
      revision
     FROM execution_file_read_operations WHERE operation_id = ?`,
  ).get(operationId);

const readOperationById = (
  database: DatabaseSync,
  operationId: string,
): ExecutionFileReadOperation => {
  const row = selectOperationById(database, operationId);
  if (row !== undefined) return toOperation(row);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted execution file read operation is missing.",
  );
};

const operationIdFromCommand = (result: PersistedCommandResult): string => {
  try {
    return decodePreparedPayload(JSON.parse(result.resultJson)).operationId;
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted execution file read receipt is invalid.",
    );
  }
};

export const executionFileReadResultFromCommand = (
  database: DatabaseSync,
  commandId: string,
  result: PersistedCommandResult,
): ExecutionFileReadResult =>
  executionFileReadResultSchema.parse({
    delivery: result.duplicate ? "duplicate" : "new",
    method: "execution.file.read",
    operation: readOperationById(database, operationIdFromCommand(result)),
    receipt: commandReceiptFromPersisted(commandId, result),
  });

const requireInstanceRevision = (
  database: DatabaseSync,
  parameters: ExecutionFileReadParameters,
  recordedAt: string,
): void => {
  const result = database
    .prepare(
      `UPDATE execution_instances SET revision = revision + 1, updated_at = ?
       WHERE instance_id = ? AND revision = ? AND state = 'folder-bound'`,
    )
    .run(
      recordedAt,
      parameters.instanceId,
      BigInt(parameters.expectedRevision),
    );
  if (result.changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The execution instance changed before the file read was prepared.",
    true,
  );
};

type PrepareFileReadInput = {
  readonly parameters: ExecutionFileReadParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const persistedReadCommand = (input: {
  readonly operationId: string;
  readonly parameters: ExecutionFileReadParameters;
  readonly requestDigest: string;
}) => ({
  actorId: LOCAL_USER_ACTOR_ID,
  aggregateId: input.parameters.instanceId,
  aggregateType: EXECUTION_INSTANCE_AGGREGATE,
  commandId: input.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    instanceId: input.parameters.instanceId,
    operationId: input.operationId,
  }),
  eventType: "execution.file.read.prepared",
  expectedRevision: BigInt(input.parameters.expectedRevision),
  method: "execution.file.read",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ operationId: input.operationId }),
  targetId: input.parameters.instanceId,
  targetType: EXECUTION_INSTANCE_AGGREGATE,
});

type PreparedFileReadWrite = {
  readonly database: DatabaseSync;
  readonly instanceRevision: string;
  readonly operationId: string;
  readonly parameters: ExecutionFileReadParameters;
  readonly recordedAt: string;
};

const insertPreparedOperation = (input: PreparedFileReadWrite): void => {
  acquireExecutionOperationLease({
    database: input.database,
    instanceId: input.parameters.instanceId,
    kind: "file-read",
    operationId: input.operationId,
    recordedAt: input.recordedAt,
  });
  input.database
    .prepare(
      `INSERT INTO execution_file_read_operations(
        operation_id, instance_id, command_id, relative_path, state,
        instance_revision, revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'prepared', ?, 1, ?, ?)`,
    )
    .run(
      input.operationId,
      input.parameters.instanceId,
      input.parameters.commandId,
      input.parameters.relativePath,
      BigInt(input.instanceRevision),
      input.recordedAt,
      input.recordedAt,
    );
};

const replayPreparedFileRead = (
  database: DatabaseSync,
  input: PrepareFileReadInput,
): ExecutionFileReadResult | undefined => {
  const existing = findPersistedCommand(database, {
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: input.parameters.commandId,
    method: "execution.file.read",
    requestDigest: input.requestDigest,
  });
  return existing === undefined
    ? undefined
    : executionFileReadResultFromCommand(
        database,
        input.parameters.commandId,
        existing,
      );
};

const commitPreparedFileRead = (
  database: DatabaseSync,
  input: PrepareFileReadInput,
): ExecutionFileReadResult => {
  const operationId = `operation_${randomUUID().replaceAll("-", "")}`;
  const result = commitCommandWithReceiptMutation({
    database,
    input: persistedReadCommand({ operationId, ...input }),
    mutateAfterReceipt: (receipt) => {
      requireInstanceRevision(database, input.parameters, input.recordedAt);
      insertPreparedOperation({
        ...input,
        database,
        instanceRevision: receipt.aggregateRevision,
        operationId,
      });
    },
    receiptId: `receipt_${randomUUID().replaceAll("-", "")}`,
    recordedAt: input.recordedAt,
  });
  return executionFileReadResultFromCommand(
    database,
    input.parameters.commandId,
    result,
  );
};

export const prepareExecutionFileRead = (
  database: DatabaseSync,
  rawInput: PrepareFileReadInput,
): ExecutionFileReadResult => {
  const input = {
    ...rawInput,
    parameters: executionFileReadParametersSchema.parse(rawInput.parameters),
  };
  return (
    replayPreparedFileRead(database, input) ??
    commitPreparedFileRead(database, input)
  );
};

export type ExecutionFileReadClaim =
  | {
      readonly kind: "claimed";
      readonly operation: ExecutionFileReadOperation;
      readonly relativePath: string;
    }
  | {
      readonly kind: "not-dispatchable";
      readonly operation: ExecutionFileReadOperation;
    };

const operationRelativePath = (
  database: DatabaseSync,
  operationId: string,
): string => {
  const row = database
    .prepare(
      `SELECT relative_path AS relativePath
       FROM execution_file_read_operations WHERE operation_id = ?`,
    )
    .get(operationId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The execution file read launch record is missing.",
    );
  }
  return decodeLaunchRow(row).relativePath;
};

const markOperationRunning = (
  database: DatabaseSync,
  operationId: string,
  recordedAt: string,
): void => {
  const result = database
    .prepare(
      `UPDATE execution_file_read_operations
       SET state = 'running', revision = revision + 1, updated_at = ?
       WHERE operation_id = ? AND state = 'prepared'`,
    )
    .run(recordedAt, operationId);
  if (result.changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The execution file read operation was already claimed.",
    true,
  );
};

export const claimPreparedExecutionFileRead = (
  database: DatabaseSync,
  operationId: string,
  recordedAt: string,
): ExecutionFileReadClaim => {
  const current = readOperationById(database, operationId);
  if (current.state !== "prepared") {
    return { kind: "not-dispatchable", operation: current };
  }
  transitionExecutionOperation({
    commandId: current.commandId,
    database,
    eventType: "execution.file.read.running",
    instanceId: current.instanceId,
    instanceRevision: readExecutionInstanceRevision(
      database,
      current.instanceId,
    ),
    mutate: () => {
      markOperationRunning(database, operationId, recordedAt);
    },
    operationId,
    recordedAt,
  });
  return {
    kind: "claimed",
    operation: readOperationById(database, operationId),
    relativePath: operationRelativePath(database, operationId),
  };
};

export type ExecutionFileReadFailure =
  | "file_changed"
  | "file_not_found"
  | "file_not_regular"
  | "file_too_large"
  | "path_invalid";

export type ExecutionFileReadSettlement =
  | {
      readonly bytes: Uint8Array;
      readonly contentDigest: `sha256:${string}`;
      readonly state: "succeeded";
    }
  | {
      readonly failure: ExecutionFileReadFailure;
      readonly state: "failed";
    }
  | { readonly state: "outcome_unknown" };

const boundedBytes = (bytes: Uint8Array): string => {
  if (bytes.byteLength > MAX_EXECUTION_FILE_READ_BYTES) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The execution file read exceeds its persisted bound.",
    );
  }
  return Buffer.from(bytes).toString("base64");
};

type SettlementColumns = {
  readonly byteLength: bigint | null;
  readonly bytesBase64: null | string;
  readonly contentDigest: null | string;
  readonly failure: ExecutionFileReadFailure | null;
};

const settlementColumns = (
  settlement: ExecutionFileReadSettlement,
): SettlementColumns => {
  if (settlement.state === "succeeded") {
    return {
      byteLength: BigInt(settlement.bytes.byteLength),
      bytesBase64: boundedBytes(settlement.bytes),
      contentDigest: settlement.contentDigest,
      failure: nullValue,
    };
  }
  return settlement.state === "failed"
    ? {
        byteLength: nullValue,
        bytesBase64: nullValue,
        contentDigest: nullValue,
        failure: settlement.failure,
      }
    : {
        byteLength: nullValue,
        bytesBase64: nullValue,
        contentDigest: nullValue,
        failure: nullValue,
      };
};

const writeSettledOperation = (input: {
  readonly database: DatabaseSync;
  readonly operationId: string;
  readonly recordedAt: string;
  readonly settlement: ExecutionFileReadSettlement;
}): void => {
  const values = settlementColumns(input.settlement);
  const result = input.database
    .prepare(
      `UPDATE execution_file_read_operations SET
        state = ?, failure_reason = ?, bytes_base64 = ?, byte_length = ?,
        content_digest = ?, revision = revision + 1, updated_at = ?
       WHERE operation_id = ? AND state = 'running'`,
    )
    .run(
      input.settlement.state,
      values.failure,
      values.bytesBase64,
      values.byteLength,
      values.contentDigest,
      input.recordedAt,
      input.operationId,
    );
  if (result.changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The execution file read operation changed before settlement.",
    true,
  );
};

type SettleFileReadInput = {
  readonly operationId: string;
  readonly recordedAt: string;
  readonly settlement: ExecutionFileReadSettlement;
};

const settleMutation = (
  database: DatabaseSync,
  current: ExecutionFileReadOperation,
  input: SettleFileReadInput,
): void => {
  writeSettledOperation({ database, ...input });
  releaseExecutionOperationLease({
    database,
    instanceId: current.instanceId,
    kind: "file-read",
    operationId: input.operationId,
  });
};

export const settleExecutionFileRead = (
  database: DatabaseSync,
  input: SettleFileReadInput,
): ExecutionFileReadOperation => {
  const current = readOperationById(database, input.operationId);
  if (current.state !== "running") return current;
  transitionExecutionOperation({
    commandId: current.commandId,
    database,
    eventType: `execution.file.read.${input.settlement.state}`,
    instanceId: current.instanceId,
    instanceRevision: readExecutionInstanceRevision(
      database,
      current.instanceId,
    ),
    mutate: () => {
      settleMutation(database, current, input);
    },
    operationId: input.operationId,
    recordedAt: input.recordedAt,
  });
  return readOperationById(database, input.operationId);
};

export const reconcileRunningExecutionFileReads = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const rows = database
    .prepare(
      `SELECT operation_id AS operationId
       FROM execution_file_read_operations WHERE state = 'running'
       ORDER BY sequence LIMIT 129`,
    )
    .all();
  if (rows.length > 128) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The in-flight execution file read count exceeds its bound.",
    );
  }
  rows.forEach((row) => {
    const operationId = Schema.decodeUnknownSync(
      Schema.Struct({ operationId: Schema.String }),
    )(row).operationId;
    settleExecutionFileRead(database, {
      operationId,
      recordedAt,
      settlement: { state: "outcome_unknown" },
    });
  });
  return rows.length;
};
