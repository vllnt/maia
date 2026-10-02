import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  EXECUTION_SCHEMA_VERSION,
  type ExecutionCommandOperation,
  executionCommandOperationSchema,
  type ExecutionCommandRunParameters,
  executionCommandRunParametersSchema,
  type ExecutionCommandRunResult,
  executionCommandRunResultSchema,
  MAX_EXECUTION_COMMAND_OUTPUT_BYTES,
} from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/codec.js";
import { makeNodeRuntimeError } from "../../runtime/errors.js";
import {
  appendFollowUpEventWithMutation,
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/journal.js";
import { advanceSignedSqliteInteger } from "../../storage/journal/sqlite-integer.js";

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
  cleanup: Schema.String,
  commandId: Schema.String,
  exitCode: Schema.NullOr(Schema.BigInt),
  exitSignal: Schema.NullOr(Schema.String),
  id: Schema.String,
  instanceId: Schema.String,
  instanceRevision: Schema.BigInt,
  revision: Schema.BigInt,
  state: Schema.String,
  stderrBase64: Schema.NullOr(Schema.String),
  stdoutBase64: Schema.NullOr(Schema.String),
});
const decodeOperationRow = Schema.decodeUnknownSync(operationRowSchema);

const preparedPayloadSchema = Schema.Struct({ operationId: Schema.String });
const decodePreparedPayload = Schema.decodeUnknownSync(preparedPayloadSchema);

const operationLaunchRowSchema = Schema.Struct({
  argumentsJson: Schema.String,
  executable: Schema.String,
});
const decodeOperationLaunchRow = Schema.decodeUnknownSync(
  operationLaunchRowSchema,
);
const operationArgumentsSchema = Schema.Array(Schema.String);
const decodeOperationArguments = Schema.decodeUnknownSync(
  operationArgumentsSchema,
);

const toOperation = (row: unknown): ExecutionCommandOperation => {
  const value = decodeOperationRow(row);
  const common = {
    cleanup: value.cleanup,
    commandId: value.commandId,
    id: value.id,
    instanceId: value.instanceId,
    instanceRevision: value.instanceRevision.toString(),
    revision: value.revision.toString(),
    schemaVersion: EXECUTION_SCHEMA_VERSION,
    state: value.state,
  };
  return executionCommandOperationSchema.parse(
    value.state === "succeeded" || value.state === "failed"
      ? {
          ...common,
          exit: {
            code:
              value.exitCode === nullValue ? nullValue : Number(value.exitCode),
            signal: value.exitSignal,
          },
          stderrBase64: value.stderrBase64,
          stdoutBase64: value.stdoutBase64,
        }
      : common,
  );
};

const selectOperationById = (
  database: DatabaseSync,
  operationId: string,
): unknown =>
  statementWithBigInts(
    database,
    `SELECT operation_id AS id, instance_id AS instanceId,
      command_id AS commandId, state, cleanup_state AS cleanup,
      exit_code AS exitCode, exit_signal AS exitSignal,
      stdout_base64 AS stdoutBase64, stderr_base64 AS stderrBase64,
      instance_revision AS instanceRevision, revision
     FROM execution_command_operations WHERE operation_id = ?`,
  ).get(operationId);

const readOperationById = (
  database: DatabaseSync,
  operationId: string,
): ExecutionCommandOperation => {
  const row = selectOperationById(database, operationId);
  if (row !== undefined) return toOperation(row);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted execution command operation is missing.",
  );
};

const operationIdFromCommand = (result: PersistedCommandResult): string => {
  try {
    return decodePreparedPayload(JSON.parse(result.resultJson)).operationId;
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted execution command receipt is invalid.",
    );
  }
};

export const executionCommandRunResultFromCommand = (
  database: DatabaseSync,
  commandId: string,
  result: PersistedCommandResult,
): ExecutionCommandRunResult =>
  executionCommandRunResultSchema.parse({
    delivery: result.duplicate ? "duplicate" : "new",
    method: "execution.command.run",
    operation: readOperationById(database, operationIdFromCommand(result)),
    receipt: commandReceiptFromPersisted(commandId, result),
  });

const requireInstanceRevision = (
  database: DatabaseSync,
  parameters: ExecutionCommandRunParameters,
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
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The execution instance changed before the command was prepared.",
      true,
    );
  }
};

type PreparedOperationInput = {
  readonly database: DatabaseSync;
  readonly instanceRevision: string;
  readonly operationId: string;
  readonly parameters: ExecutionCommandRunParameters;
  readonly recordedAt: string;
};

export type ExecutionOperationKind =
  "command" | "file-read" | "worktree-checkpoint";

export const acquireExecutionOperationLease = (input: {
  readonly database: DatabaseSync;
  readonly instanceId: string;
  readonly kind: ExecutionOperationKind;
  readonly operationId: string;
  readonly recordedAt: string;
}): void => {
  const active = input.database
    .prepare(
      `SELECT operation_id FROM execution_active_operations
       WHERE instance_id = ?`,
    )
    .get(input.instanceId);
  if (active !== undefined) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The execution instance already has an active operation.",
      true,
    );
  }
  input.database
    .prepare(
      `INSERT INTO execution_active_operations(
        instance_id, operation_kind, operation_id, created_at
      ) VALUES (?, ?, ?, ?)`,
    )
    .run(input.instanceId, input.kind, input.operationId, input.recordedAt);
};

export const releaseExecutionOperationLease = (input: {
  readonly database: DatabaseSync;
  readonly instanceId: string;
  readonly kind: ExecutionOperationKind;
  readonly operationId: string;
}): void => {
  const result = input.database
    .prepare(
      `DELETE FROM execution_active_operations
       WHERE instance_id = ? AND operation_kind = ? AND operation_id = ?`,
    )
    .run(input.instanceId, input.kind, input.operationId);
  if (result.changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The execution active-operation lease is missing.",
  );
};

const insertPreparedOperation = (input: PreparedOperationInput): void => {
  acquireExecutionOperationLease({
    database: input.database,
    instanceId: input.parameters.instanceId,
    kind: "command",
    operationId: input.operationId,
    recordedAt: input.recordedAt,
  });
  input.database
    .prepare(
      `INSERT INTO execution_command_operations(
        operation_id, instance_id, command_id, executable, arguments_json,
        state, cleanup_state, instance_revision, revision, created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, 'prepared', 'pending', ?, 1, ?, ?)`,
    )
    .run(
      input.operationId,
      input.parameters.instanceId,
      input.parameters.commandId,
      input.parameters.executable,
      JSON.stringify(input.parameters.argv),
      BigInt(input.instanceRevision),
      input.recordedAt,
      input.recordedAt,
    );
};

const persistedRunCommand = (input: {
  readonly operationId: string;
  readonly parameters: ExecutionCommandRunParameters;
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
  eventType: "execution.command.prepared",
  expectedRevision: BigInt(input.parameters.expectedRevision),
  method: "execution.command.run",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ operationId: input.operationId }),
  targetId: input.parameters.instanceId,
  targetType: EXECUTION_INSTANCE_AGGREGATE,
});

type PrepareCommandInput = {
  readonly parameters: ExecutionCommandRunParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const replayPreparedCommand = (
  database: DatabaseSync,
  input: PrepareCommandInput,
): ExecutionCommandRunResult | undefined => {
  const existing = findPersistedCommand(database, {
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: input.parameters.commandId,
    method: "execution.command.run",
    requestDigest: input.requestDigest,
  });
  return existing === undefined
    ? undefined
    : executionCommandRunResultFromCommand(
        database,
        input.parameters.commandId,
        existing,
      );
};

const commitPreparedCommand = (
  database: DatabaseSync,
  input: PrepareCommandInput,
): ExecutionCommandRunResult => {
  const operationId = `operation_${randomUUID().replaceAll("-", "")}`;
  const result = commitCommandWithReceiptMutation({
    database,
    input: persistedRunCommand({ operationId, ...input }),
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
  return executionCommandRunResultFromCommand(
    database,
    input.parameters.commandId,
    result,
  );
};

export const prepareExecutionCommand = (
  database: DatabaseSync,
  rawInput: PrepareCommandInput,
): ExecutionCommandRunResult => {
  const input = {
    ...rawInput,
    parameters: executionCommandRunParametersSchema.parse(rawInput.parameters),
  };
  return (
    replayPreparedCommand(database, input) ??
    commitPreparedCommand(database, input)
  );
};

type InstanceRevisionInput = {
  readonly database: DatabaseSync;
  readonly instanceId: string;
  readonly previousRevision: bigint;
  readonly recordedAt: string;
};

const updateInstanceRevision = (input: InstanceRevisionInput): void => {
  const result = input.database
    .prepare(
      `UPDATE execution_instances SET revision = ?, updated_at = ?
       WHERE instance_id = ? AND revision = ?`,
    )
    .run(
      advanceSignedSqliteInteger(input.previousRevision),
      input.recordedAt,
      input.instanceId,
      input.previousRevision,
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The execution instance changed before the operation transition.",
      true,
    );
  }
};

export type OperationTransitionInput = {
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly eventType: string;
  readonly instanceId: string;
  readonly instanceRevision: bigint;
  readonly mutate: () => void;
  readonly operationId: string;
  readonly recordedAt: string;
};

const transitionMutation = (input: OperationTransitionInput): void => {
  input.mutate();
  updateInstanceRevision({
    database: input.database,
    instanceId: input.instanceId,
    previousRevision: input.instanceRevision,
    recordedAt: input.recordedAt,
  });
};

export const transitionExecutionOperation = (
  input: OperationTransitionInput,
): void => {
  appendFollowUpEventWithMutation({
    database: input.database,
    event: {
      aggregateId: input.instanceId,
      aggregateType: EXECUTION_INSTANCE_AGGREGATE,
      commandId: input.commandId,
      eventPayloadJson: JSON.stringify({ operationId: input.operationId }),
      eventType: input.eventType,
      expectedRevision: input.instanceRevision,
    },
    mutate: () => {
      transitionMutation(input);
    },
    recordedAt: input.recordedAt,
  });
};

export const readExecutionInstanceRevision = (
  database: DatabaseSync,
  instanceId: string,
): bigint => {
  const row = statementWithBigInts(
    database,
    "SELECT revision FROM execution_instances WHERE instance_id = ?",
  ).get(instanceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The execution command instance is missing.",
    );
  }
  return Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.BigInt }))(
    row,
  ).revision;
};

export type ExecutionCommandClaim =
  | {
      readonly arguments_: readonly string[];
      readonly executable: string;
      readonly kind: "claimed";
      readonly operation: ExecutionCommandOperation;
    }
  | {
      readonly kind: "not-dispatchable";
      readonly operation: ExecutionCommandOperation;
    };

const operationLaunch = (
  database: DatabaseSync,
  operationId: string,
): { readonly arguments_: readonly string[]; readonly executable: string } => {
  const row = database
    .prepare(
      `SELECT executable, arguments_json AS argumentsJson
       FROM execution_command_operations WHERE operation_id = ?`,
    )
    .get(operationId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The execution command launch record is missing.",
    );
  }
  const launch = decodeOperationLaunchRow(row);
  return {
    arguments_: decodeOperationArguments(JSON.parse(launch.argumentsJson)),
    executable: launch.executable,
  };
};

const markOperationRunning = (
  database: DatabaseSync,
  operationId: string,
  recordedAt: string,
): void => {
  const result = database
    .prepare(
      `UPDATE execution_command_operations
       SET state = 'running', revision = revision + 1, updated_at = ?
       WHERE operation_id = ? AND state = 'prepared'`,
    )
    .run(recordedAt, operationId);
  if (result.changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The execution command operation was already claimed.",
    true,
  );
};

export const claimPreparedExecutionCommand = (
  database: DatabaseSync,
  operationId: string,
  recordedAt: string,
): ExecutionCommandClaim => {
  const current = readOperationById(database, operationId);
  if (current.state !== "prepared") {
    return { kind: "not-dispatchable", operation: current };
  }
  transitionExecutionOperation({
    commandId: current.commandId,
    database,
    eventType: "execution.command.running",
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
    ...operationLaunch(database, operationId),
    kind: "claimed",
    operation: readOperationById(database, operationId),
  };
};

const requireBoundedOutput = (value: Uint8Array): string => {
  if (value.byteLength > MAX_EXECUTION_COMMAND_OUTPUT_BYTES) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The execution command output exceeds its persisted bound.",
    );
  }
  return Buffer.from(value).toString("base64");
};

type SettledExecutionCommand = {
  readonly exit: {
    readonly code: null | number;
    readonly signal: null | string;
  };
  readonly state: "failed" | "succeeded";
  readonly stderr: Uint8Array;
  readonly stdout: Uint8Array;
};

export type ExecutionCommandSettlement =
  SettledExecutionCommand | { readonly state: "outcome_unknown" };

type SettlementColumns = {
  readonly cleanup: "clean" | "unknown";
  readonly exitCode: null | number;
  readonly exitSignal: null | string;
  readonly stderrBase64: null | string;
  readonly stdoutBase64: null | string;
};

const settlementColumns = (
  settlement: ExecutionCommandSettlement,
): SettlementColumns =>
  settlement.state === "outcome_unknown"
    ? {
        cleanup: "unknown",
        exitCode: nullValue,
        exitSignal: nullValue,
        stderrBase64: nullValue,
        stdoutBase64: nullValue,
      }
    : {
        cleanup: "clean",
        exitCode: settlement.exit.code,
        exitSignal: settlement.exit.signal,
        stderrBase64: requireBoundedOutput(settlement.stderr),
        stdoutBase64: requireBoundedOutput(settlement.stdout),
      };

type SettledOperationWrite = {
  readonly columns: SettlementColumns;
  readonly database: DatabaseSync;
  readonly operationId: string;
  readonly recordedAt: string;
  readonly state: ExecutionCommandSettlement["state"];
};

const writeSettledOperation = (input: SettledOperationWrite): number =>
  Number(
    input.database
      .prepare(
        `UPDATE execution_command_operations SET
        state = ?, cleanup_state = ?, exit_code = ?, exit_signal = ?,
        stdout_base64 = ?, stderr_base64 = ?, revision = revision + 1,
        updated_at = ?
       WHERE operation_id = ? AND state = 'running'`,
      )
      .run(
        input.state,
        input.columns.cleanup,
        input.columns.exitCode,
        input.columns.exitSignal,
        input.columns.stdoutBase64,
        input.columns.stderrBase64,
        input.recordedAt,
        input.operationId,
      ).changes,
  );

const updateSettledOperation = (input: SettledOperationWrite): void => {
  if (writeSettledOperation(input) === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The execution command operation changed before settlement.",
    true,
  );
};

type SettleRunningCommandInput = {
  readonly current: ExecutionCommandOperation;
  readonly database: DatabaseSync;
  readonly operationId: string;
  readonly recordedAt: string;
  readonly settlement: ExecutionCommandSettlement;
};

const settleCommandMutation = (input: SettleRunningCommandInput): void => {
  updateSettledOperation({
    columns: settlementColumns(input.settlement),
    database: input.database,
    operationId: input.operationId,
    recordedAt: input.recordedAt,
    state: input.settlement.state,
  });
  releaseExecutionOperationLease({
    database: input.database,
    instanceId: input.current.instanceId,
    kind: "command",
    operationId: input.operationId,
  });
};

const settleRunningOperation = (input: SettleRunningCommandInput): void => {
  transitionExecutionOperation({
    commandId: input.current.commandId,
    database: input.database,
    eventType: `execution.command.${input.settlement.state}`,
    instanceId: input.current.instanceId,
    instanceRevision: readExecutionInstanceRevision(
      input.database,
      input.current.instanceId,
    ),
    mutate: () => {
      settleCommandMutation(input);
    },
    operationId: input.operationId,
    recordedAt: input.recordedAt,
  });
};

type SettleExecutionCommandInput = {
  readonly operationId: string;
  readonly recordedAt: string;
  readonly settlement: ExecutionCommandSettlement;
};

export const settleExecutionCommand = (
  database: DatabaseSync,
  input: SettleExecutionCommandInput,
): ExecutionCommandOperation => {
  const current = readOperationById(database, input.operationId);
  if (current.state !== "running") return current;
  settleRunningOperation({ current, database, ...input });
  return readOperationById(database, input.operationId);
};

export const reconcileRunningExecutionCommands = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const rows = database
    .prepare(
      `SELECT operation_id AS operationId
       FROM execution_command_operations WHERE state = 'running'
       ORDER BY sequence LIMIT 129`,
    )
    .all();
  if (rows.length > 128) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The in-flight execution command count exceeds its bound.",
    );
  }
  rows.forEach((row) => {
    const operationId = Schema.decodeUnknownSync(
      Schema.Struct({ operationId: Schema.String }),
    )(row).operationId;
    settleExecutionCommand(database, {
      operationId,
      recordedAt,
      settlement: { state: "outcome_unknown" },
    });
  });
  return rows.length;
};

export const executionOperationStoreInternals = {
  claimPreparedExecutionCommand,
  prepareExecutionCommand,
  reconcileRunningExecutionCommands,
  settleExecutionCommand,
} as const;
