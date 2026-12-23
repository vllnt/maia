import { Schema } from "effect";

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

export const decodeMutationRow = Schema.decodeUnknownSync(mutationRowSchema);

const recordedAtTextSchema = Schema.String.check(
  Schema.isBetweenLength(20, 64),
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

export const mutationSelect = `SELECT command_id AS commandId,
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

export type LiveTerminalMutationIdentity = {
  readonly commandId: string;
  readonly effectPhase: LiveTerminalMutationRecord["effectPhase"];
  readonly generation: number;
  readonly mutationSequence: number;
  readonly nativeOperationSequence?: null | number;
  readonly terminalId: string;
};
