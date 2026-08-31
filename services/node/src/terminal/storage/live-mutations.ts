import type { DatabaseSync } from "node:sqlite";

import { MAX_TERMINAL_MUTATION_SEQUENCE } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors.js";

import { readLiveTerminalSession } from "./live-record.js";
import {
  advanceLiveTerminalSqliteInteger,
  nextLiveTerminalBoundedSequence,
} from "./sqlite-counter.js";

const mutationRowSchema = Schema.Struct({
  commandId: Schema.String,
  controllerEpoch: Schema.NullOr(Schema.String),
  controllerRevision: Schema.NullOr(Schema.String),
  dispatchState: Schema.Literals([
    "acknowledged",
    "attempted",
    "dispatching",
    "outcome_unknown",
    "prepared",
  ]),
  effectPhase: Schema.Literals([
    "native-effect",
    "policy",
    "source-cleanup",
    "target-start",
  ]),
  generation: Schema.Number,
  inputByteLength: Schema.NullOr(Schema.Number),
  inputDigest: Schema.NullOr(Schema.String),
  inputId: Schema.NullOr(Schema.String),
  inputSequence: Schema.NullOr(Schema.Number),
  method: Schema.Literals([
    "terminal.controller.acquire",
    "terminal.controller.release",
    "terminal.controller.renew",
    "terminal.controller.request",
    "terminal.create",
    "terminal.input.write",
    "terminal.session.close",
    "terminal.session.delete",
    "terminal.session.resize",
    "terminal.session.restart",
    "terminal.session.signal",
  ]),
  mutationSequence: Schema.Number,
  nativeOperationSequence: Schema.NullOr(Schema.Number),
  plannedTargetGeneration: Schema.NullOr(Schema.Number),
  requestDigest: Schema.String,
  resizeColumns: Schema.NullOr(Schema.Number),
  resizeRows: Schema.NullOr(Schema.Number),
  signalName: Schema.NullOr(Schema.String),
  sourceCleanupAcknowledgementDigest: Schema.NullOr(Schema.String),
  targetAttempt: Schema.NullOr(
    Schema.Literals(["attempted", "may-have-been-attempted", "not-attempted"]),
  ),
  terminalId: Schema.String,
});

export type LiveTerminalMutationRecord = typeof mutationRowSchema.Type;

const decodeMutationRow = Schema.decodeUnknownSync(mutationRowSchema);
const nullValue: null = JSON.parse("null");
const recordedAtTextSchema = Schema.String.check(
  Schema.isLengthBetween(20, 64),
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u),
);
const decodeRecordedAtText = Schema.decodeUnknownSync(recordedAtTextSchema);
const decodeRecordedAtUtc = Schema.decodeUnknownSync(
  Schema.DateTimeUtcFromString,
);

export const validateLiveTerminalRecordedAt = (recordedAt: string): string => {
  const exact = decodeRecordedAtText(recordedAt);
  decodeRecordedAtUtc(exact);
  return exact;
};

const mutationSelect = `SELECT command_id AS commandId,
  terminal_id AS terminalId, generation,
  planned_target_generation AS plannedTargetGeneration,
  mutation_sequence AS mutationSequence,
  native_operation_sequence AS nativeOperationSequence, method,
  request_digest AS requestDigest,
  CAST(controller_epoch AS TEXT) AS controllerEpoch,
  CAST(controller_revision AS TEXT) AS controllerRevision,
  input_id AS inputId,
  input_sequence AS inputSequence, input_byte_length AS inputByteLength,
  input_digest AS inputDigest,
  resize_columns AS resizeColumns, resize_rows AS resizeRows,
  signal_name AS signalName,
  effect_phase AS effectPhase, dispatch_state AS dispatchState,
  target_attempt AS targetAttempt,
  source_cleanup_ack_digest AS sourceCleanupAcknowledgementDigest
  FROM terminal_live_mutations`;

export const readLiveTerminalMutation = (
  database: DatabaseSync,
  commandId: string,
): LiveTerminalMutationRecord => {
  const row = database
    .prepare(`${mutationSelect} WHERE command_id = ?`)
    .get(commandId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The live Terminal mutation was not found.",
    );
  }
  return decodeMutationRow(row);
};

const withImmediateTransaction = <TValue>(
  database: DatabaseSync,
  operation: () => TValue,
): TValue => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = operation();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export type LiveTerminalMutationIdentity = {
  readonly commandId: string;
  readonly effectPhase: LiveTerminalMutationRecord["effectPhase"];
  readonly generation: number;
  readonly mutationSequence: number;
  readonly nativeOperationSequence?: null | number;
  readonly terminalId: string;
};

const requireMutationIdentity = (
  record: LiveTerminalMutationRecord,
  identity: LiveTerminalMutationIdentity,
): void => {
  if (
    record.commandId !== identity.commandId ||
    record.terminalId !== identity.terminalId ||
    record.generation !== identity.generation ||
    record.mutationSequence !== identity.mutationSequence ||
    record.nativeOperationSequence !==
      (identity.nativeOperationSequence ?? nullValue) ||
    record.effectPhase !== identity.effectPhase
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The live Terminal mutation identity is stale.",
      true,
    );
  }
};

/** The Effect caller proves external authority before this durable claim. */
const claimMutationInTransaction = (
  database: DatabaseSync,
  input: LiveTerminalMutationIdentity & { readonly recordedAt: string },
  revalidateDatabaseAuthority?: () => void,
): LiveTerminalMutationRecord => {
  const current = readLiveTerminalMutation(database, input.commandId);
  requireMutationIdentity(current, input);
  if (current.dispatchState !== "prepared") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The live Terminal native effect has already crossed its dispatch boundary.",
    );
  }
  revalidateDatabaseAuthority?.();
  const targetAttempt =
    current.method === "terminal.session.restart" &&
    current.effectPhase === "target-start"
      ? "may-have-been-attempted"
      : current.targetAttempt;
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'dispatching', target_attempt = ?, updated_at = ?
       WHERE command_id = ?`,
    )
    .run(targetAttempt, input.recordedAt, input.commandId);
  return readLiveTerminalMutation(database, input.commandId);
};

const claimLiveTerminalMutationDispatchWithDatabaseAuthority = (
  database: DatabaseSync,
  input: LiveTerminalMutationIdentity & { readonly recordedAt: string },
  revalidateDatabaseAuthority?: () => void,
): LiveTerminalMutationRecord => {
  validateLiveTerminalRecordedAt(input.recordedAt);
  return withImmediateTransaction(database, () =>
    claimMutationInTransaction(database, input, revalidateDatabaseAuthority),
  );
};

export const claimLiveTerminalMutationDispatch = (
  database: DatabaseSync,
  input: LiveTerminalMutationIdentity & { readonly recordedAt: string },
): LiveTerminalMutationRecord =>
  claimLiveTerminalMutationDispatchWithDatabaseAuthority(database, input);

export const liveTerminalMutationInternals = {
  claimLiveTerminalMutationDispatchWithDatabaseAuthority,
};

export const markLiveTerminalMutationAttempted = (
  database: DatabaseSync,
  identity: LiveTerminalMutationIdentity & { readonly recordedAt: string },
): LiveTerminalMutationRecord => {
  const recordedAt = validateLiveTerminalRecordedAt(identity.recordedAt);
  return withImmediateTransaction(database, () => {
    const current = readLiveTerminalMutation(database, identity.commandId);
    requireMutationIdentity(current, identity);
    if (current.dispatchState !== "dispatching") {
      throw makeNodeRuntimeError(
        "storage_conflict",
        "The live Terminal mutation is not dispatching.",
      );
    }
    const targetAttempt =
      current.method === "terminal.session.restart" &&
      current.effectPhase === "target-start"
        ? "attempted"
        : current.targetAttempt;
    database
      .prepare(
        `UPDATE terminal_live_mutations
         SET dispatch_state = 'attempted', target_attempt = ?,
           updated_at = ?
         WHERE command_id = ?`,
      )
      .run(targetAttempt, recordedAt, identity.commandId);
    return readLiveTerminalMutation(database, identity.commandId);
  });
};

export type PrepareLiveTerminalRestartInput = {
  readonly commandId: string;
  readonly controllerEpoch: string;
  readonly controllerRevision: string;
  readonly expectedRevision: string;
  readonly generation: number;
  readonly recordedAt: string;
  readonly requestDigest: string;
  readonly terminalId: string;
};

type RestartPreparation = {
  readonly cleanupState: string;
  readonly mutationHead: string;
  readonly revision: string;
  readonly state: string;
};

const readRestartPreparation = (
  database: DatabaseSync,
  input: PrepareLiveTerminalRestartInput,
): RestartPreparation => {
  const row = database
    .prepare(
      `SELECT state, cleanup_state AS cleanupState,
        CAST(revision AS TEXT) AS revision,
        CAST(mutation_head AS TEXT) AS mutationHead
       FROM terminal_live_sessions
       WHERE terminal_id = ? AND generation = ? AND deleted_at IS NULL`,
    )
    .get(input.terminalId, input.generation) as RestartPreparation | undefined;
  if (row?.revision !== input.expectedRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The live Terminal restart fence is stale.",
      true,
    );
  }
  return row;
};

type PreparedRestartInsert = {
  readonly mutationSequence: number;
  readonly restart: PrepareLiveTerminalRestartInput;
  readonly sourceCleanupRequired: boolean;
};

const preparedRestartSql = `INSERT INTO terminal_live_mutations(
  command_id, terminal_id, generation, planned_target_generation,
  restart_source_cleanup_required, mutation_sequence,
  native_operation_sequence, method,
  request_digest, controller_epoch, controller_revision, effect_phase,
  dispatch_state, target_attempt, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, 'terminal.session.restart', ?, ?, ?, ?,
  'prepared', 'not-attempted', ?, ?)`;

const insertPreparedRestart = (
  database: DatabaseSync,
  input: PreparedRestartInsert,
): void => {
  const { mutationSequence, restart, sourceCleanupRequired } = input;
  database
    .prepare(preparedRestartSql)
    .run(
      restart.commandId,
      restart.terminalId,
      restart.generation,
      restart.generation + 1,
      sourceCleanupRequired ? 1 : 0,
      mutationSequence,
      nullValue,
      restart.requestDigest,
      BigInt(restart.controllerEpoch),
      BigInt(restart.controllerRevision),
      sourceCleanupRequired ? "source-cleanup" : "target-start",
      restart.recordedAt,
      restart.recordedAt,
    );
};

const insertPendingTargetGeneration = (
  database: DatabaseSync,
  input: PrepareLiveTerminalRestartInput,
): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, cleanup_reason,
        created_at, updated_at
      ) VALUES (?, ?, 'pending', NULL, ?, ?)`,
    )
    .run(
      input.terminalId,
      input.generation + 1,
      input.recordedAt,
      input.recordedAt,
    );
};

const prepareRunningRestart = (
  database: DatabaseSync,
  context: {
    readonly input: PrepareLiveTerminalRestartInput;
    readonly mutationSequence: number;
    readonly revision: bigint;
  },
): void => {
  const { input, mutationSequence, revision } = context;
  insertPreparedRestart(database, {
    mutationSequence,
    restart: input,
    sourceCleanupRequired: true,
  });
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET state = 'restarting', revision = ?, updated_at = ?
       WHERE terminal_id = ?`,
    )
    .run(revision, input.recordedAt, input.terminalId);
};

const prepareExitedRestart = (
  database: DatabaseSync,
  context: {
    readonly input: PrepareLiveTerminalRestartInput;
    readonly mutationSequence: number;
    readonly revision: bigint;
  },
): void => {
  const { input, mutationSequence, revision } = context;
  insertPreparedRestart(database, {
    mutationSequence,
    restart: input,
    sourceCleanupRequired: false,
  });
  insertPendingTargetGeneration(database, input);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET state = 'restarting', revision = ?,
         exit_code = NULL, exit_signal = NULL, exit_observed_at = NULL,
         updated_at = ? WHERE terminal_id = ?`,
    )
    .run(revision, input.recordedAt, input.terminalId);
};

const prepareRestartInTransaction = (
  database: DatabaseSync,
  input: PrepareLiveTerminalRestartInput,
): LiveTerminalMutationRecord => {
  const session = readRestartPreparation(database, input);
  const mutationSequence = nextLiveTerminalBoundedSequence(
    session.mutationHead,
    MAX_TERMINAL_MUTATION_SEQUENCE,
  );
  const revision = advanceLiveTerminalSqliteInteger(session.revision);
  if (session.state === "running" && session.cleanupState === "pending") {
    prepareRunningRestart(database, { input, mutationSequence, revision });
  } else if (
    session.state === "exited" &&
    session.cleanupState === "known_identity_members_complete"
  ) {
    prepareExitedRestart(database, { input, mutationSequence, revision });
  } else {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The live Terminal cannot start a new restart mutation.",
    );
  }
  return readLiveTerminalMutation(database, input.commandId);
};

export const prepareLiveTerminalRestart = (
  database: DatabaseSync,
  input: PrepareLiveTerminalRestartInput,
): LiveTerminalMutationRecord => {
  validateLiveTerminalRecordedAt(input.recordedAt);
  return withImmediateTransaction(database, () =>
    prepareRestartInTransaction(database, input),
  );
};

type RecordLiveTerminalSourceCleanupInput = LiveTerminalMutationIdentity & {
  readonly acknowledgementDigest: string;
  readonly recordedAt: string;
};

const requireSourceCleanupMutation = (
  current: LiveTerminalMutationRecord,
): number => {
  if (
    current.method !== "terminal.session.restart" ||
    current.effectPhase !== "source-cleanup" ||
    current.dispatchState !== "attempted" ||
    current.plannedTargetGeneration !== current.generation + 1
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The restart source cleanup acknowledgement is stale.",
    );
  }
  return current.plannedTargetGeneration;
};

const persistSourceCleanupAcknowledgement = (
  database: DatabaseSync,
  input: RecordLiveTerminalSourceCleanupInput,
): void => {
  const session = readLiveTerminalSession(database, input.terminalId);
  const revision = advanceLiveTerminalSqliteInteger(session.revision);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET source_cleanup_ack_digest = ?, updated_at = ?
       WHERE command_id = ?`,
    )
    .run(input.acknowledgementDigest, input.recordedAt, input.commandId);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET cleanup_state = 'known_identity_members_complete',
         revision = ?, updated_at = ?
       WHERE terminal_id = ? AND generation = ?`,
    )
    .run(revision, input.recordedAt, input.terminalId, input.generation);
};

const prepareRestartTarget = (
  database: DatabaseSync,
  input: RecordLiveTerminalSourceCleanupInput,
  targetGeneration: number,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET effect_phase = 'target-start', dispatch_state = 'prepared',
         updated_at = ? WHERE command_id = ?`,
    )
    .run(input.recordedAt, input.commandId);
  database
    .prepare(
      `INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, cleanup_reason,
        created_at, updated_at
      ) VALUES (?, ?, 'pending', NULL, ?, ?)`,
    )
    .run(
      input.terminalId,
      targetGeneration,
      input.recordedAt,
      input.recordedAt,
    );
};

const recordSourceCleanupInTransaction = (
  database: DatabaseSync,
  input: RecordLiveTerminalSourceCleanupInput,
): LiveTerminalMutationRecord => {
  const current = readLiveTerminalMutation(database, input.commandId);
  requireMutationIdentity(current, input);
  const targetGeneration = requireSourceCleanupMutation(current);
  persistSourceCleanupAcknowledgement(database, input);
  prepareRestartTarget(database, input, targetGeneration);
  return readLiveTerminalMutation(database, input.commandId);
};

export const recordLiveTerminalRestartSourceCleanup = (
  database: DatabaseSync,
  input: RecordLiveTerminalSourceCleanupInput,
): LiveTerminalMutationRecord => {
  validateLiveTerminalRecordedAt(input.recordedAt);
  return withImmediateTransaction(database, () =>
    recordSourceCleanupInTransaction(database, input),
  );
};
