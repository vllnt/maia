import type { DatabaseSync } from "node:sqlite";

import {
  type LiveTerminalCloseResult,
  liveTerminalCloseResultSchema,
  type LiveTerminalFailure,
  type LiveTerminalMutationOutcomeUnknown,
  liveTerminalMutationOutcomeUnknownSchema,
  type LiveTerminalResizeResult,
  liveTerminalResizeResultSchema,
  type LiveTerminalSession,
  liveTerminalSessionSchema,
  type LiveTerminalSignalResult,
  liveTerminalSignalResultSchema,
  type LiveTerminalWriteParameters,
  type LiveTerminalWriteResult,
  liveTerminalWriteResultSchema,
  MAX_TERMINAL_MUTATION_SEQUENCE,
  MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { storedRowDecoder } from "../../../storage/schema/index.js";
import { inImmediateTransaction } from "../../../storage/transaction/index.js";
import {
  activatedMutationMethodSchema,
  assertLiveTerminalControllerLease,
  commandForResult,
  createFailureCleanupLifecycleEvent,
  insertLiveTerminalObserverEvent,
  lifecycleEvent,
  liveTerminalExitProjection,
  type LiveTerminalMutationRecord,
  liveTerminalRetentionInternals,
  LOCAL_USER_ACTOR_ID,
  makeReceipt,
  newId,
  readLiveTerminalMutation,
  transitionControllerLease,
  transitionControllerRequest,
  transitionLiveTerminalRecovery,
  transitionLiveTerminalSession,
  updateAcknowledgedMutation,
} from "../live/index.js";
import {
  advanceLiveTerminalSqliteInteger,
  LIVE_TERMINAL_EXECUTION_CAPABILITY,
  nextLiveTerminalBoundedSequence,
  readLiveTerminalSession,
} from "../record/index.js";

export type PreparedNativeMutation = {
  readonly mutation: LiveTerminalMutationRecord;
  readonly session: LiveTerminalSession;
};

type NativeMethod =
  | "terminal.input.write"
  | "terminal.session.close"
  | "terminal.session.resize"
  | "terminal.session.signal";

const nullValue: null = JSON.parse("null");

export type LiveTerminalNativePreparation = {
  readonly method: NativeMethod;
  readonly parameters:
    | LiveTerminalWriteParameters
    | {
        readonly commandId: string;
        readonly controller: LiveTerminalWriteParameters["controller"];
        readonly expectedTerminalRevision: string;
        readonly terminalId: string;
      };
  readonly recordedAt: string;
  readonly requestDigest: string;
  readonly resize?: { readonly columns: number; readonly rows: number };
  readonly signal?: {
    readonly signal: "hangup" | "interrupt" | "terminate";
  };
  readonly write?: {
    readonly byteLength: number;
    readonly inputDigest: string;
    readonly inputId: string;
    readonly inputSequence: number;
  };
};

const requireExistingMutationIdentity = (
  mutation: LiveTerminalMutationRecord,
  input: LiveTerminalNativePreparation,
): void => {
  if (
    mutation.method !== input.method ||
    mutation.requestDigest !== input.requestDigest ||
    mutation.terminalId !== input.parameters.terminalId
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier belongs to another Terminal mutation.",
    );
  }
};

const readExistingNativePreparation = (
  database: DatabaseSync,
  input: LiveTerminalNativePreparation,
): PreparedNativeMutation | undefined => {
  const existing = database
    .prepare(`SELECT 1 FROM terminal_live_mutations WHERE command_id = ?`)
    .get(input.parameters.commandId);
  if (existing === undefined) return;
  const mutation = readLiveTerminalMutation(
    database,
    input.parameters.commandId,
  );
  requireExistingMutationIdentity(mutation, input);
  return {
    mutation,
    session: readLiveTerminalSession(database, mutation.terminalId),
  };
};

const requireCompleteNativeParameters = (
  input: LiveTerminalNativePreparation,
): void => {
  const complete =
    (input.method === "terminal.input.write") === (input.write !== undefined) &&
    (input.method === "terminal.session.resize") ===
      (input.resize !== undefined) &&
    (input.method === "terminal.session.signal") ===
      (input.signal !== undefined);
  if (complete) return;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The native Terminal mutation parameters are incomplete.",
  );
};

const readNativeMutationSession = (
  database: DatabaseSync,
  input: LiveTerminalNativePreparation,
): LiveTerminalSession => {
  const session = readLiveTerminalSession(
    database,
    input.parameters.terminalId,
  );
  if (
    session.state !== "running" ||
    session.generation !== input.parameters.controller.terminalGeneration ||
    session.revision !== input.parameters.expectedTerminalRevision
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Terminal mutation fence is stale.",
      true,
    );
  assertLiveTerminalControllerLease(
    database,
    input.parameters.controller,
    input.recordedAt,
  );
  return session;
};

const readNativeMutationHeads = (database: DatabaseSync, terminalId: string) =>
  database
    .prepare(
      `SELECT CAST(mutation_head AS TEXT) AS mutationHead,
        CAST(native_operation_head AS TEXT) AS nativeOperationHead
       FROM terminal_live_sessions WHERE terminal_id = ?`,
    )
    .get(terminalId) as {
    readonly mutationHead: string;
    readonly nativeOperationHead: string;
  };

type PreparedNativeInsertContext = {
  readonly input: LiveTerminalNativePreparation;
  readonly mutationSequence: number;
  readonly nativeOperationSequence: number;
  readonly session: LiveTerminalSession;
};

const preparedNativeMutationValues = (context: PreparedNativeInsertContext) => {
  const { input, mutationSequence, nativeOperationSequence, session } = context;
  return [
    input.parameters.commandId,
    session.id,
    session.generation,
    mutationSequence,
    nativeOperationSequence,
    input.method,
    input.requestDigest,
    BigInt(input.parameters.controller.epoch),
    BigInt(input.parameters.controller.revision),
    input.write?.inputId ?? nullValue,
    input.write?.inputSequence ?? nullValue,
    input.write?.byteLength ?? nullValue,
    input.write?.inputDigest ?? nullValue,
    input.resize?.columns ?? nullValue,
    input.resize?.rows ?? nullValue,
    input.signal?.signal ?? nullValue,
    input.recordedAt,
    input.recordedAt,
  ] as const;
};

const insertPreparedNativeMutation = (
  database: DatabaseSync,
  context: PreparedNativeInsertContext,
): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, mutation_sequence,
        native_operation_sequence, method, request_digest,
        controller_epoch, controller_revision, input_id, input_sequence,
        input_byte_length, input_digest, resize_columns, resize_rows,
        signal_name, effect_phase, dispatch_state, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        'native-effect', 'prepared', ?, ?)`,
    )
    .run(...preparedNativeMutationValues(context));
};

const applyPreparedClose = (
  database: DatabaseSync,
  input: LiveTerminalNativePreparation,
  session: LiveTerminalSession,
): LiveTerminalSession => {
  if (input.method !== "terminal.session.close") return session;
  const revision = advanceLiveTerminalSqliteInteger(session.revision);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET state = 'closing', revision = ?, updated_at = ?
       WHERE terminal_id = ?`,
    )
    .run(revision, input.recordedAt, session.id);
  return lifecycleEvent(database, session, input.recordedAt);
};

const prepareNativeMutationInTransaction = (
  database: DatabaseSync,
  input: LiveTerminalNativePreparation,
): PreparedNativeMutation => {
  const existing = readExistingNativePreparation(database, input);
  if (existing !== undefined) return existing;
  requireCompleteNativeParameters(input);
  const session = readNativeMutationSession(database, input);
  const heads = readNativeMutationHeads(database, session.id);
  const mutationSequence = nextLiveTerminalBoundedSequence(
    heads.mutationHead,
    MAX_TERMINAL_MUTATION_SEQUENCE,
  );
  const nativeOperationSequence = nextLiveTerminalBoundedSequence(
    heads.nativeOperationHead,
    MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
  );
  insertPreparedNativeMutation(database, {
    input,
    mutationSequence,
    nativeOperationSequence,
    session,
  });
  return {
    mutation: readLiveTerminalMutation(database, input.parameters.commandId),
    session: applyPreparedClose(database, input, session),
  };
};

export const prepareLiveTerminalNativeMutation = (
  database: DatabaseSync,
  input: LiveTerminalNativePreparation,
): PreparedNativeMutation =>
  inImmediateTransaction(database, () =>
    prepareNativeMutationInTransaction(database, input),
  );

export type NativeAcknowledgement =
  | {
      readonly acceptedBytes: number;
      readonly byteLength: number;
      readonly fact: "pty_master_all_bytes_accepted";
      readonly inputId: string;
      readonly inputSequence: number;
      readonly sha256: string;
    }
  | {
      readonly columns: number;
      readonly fact: "tiocswinsz_succeeded";
      readonly rows: number;
    }
  | {
      readonly fact: "known_identity_members_complete";
      readonly unknownSurvivorExclusion: "unavailable";
    }
  | {
      readonly fact: "tiocsig_succeeded";
      readonly signal: "hangup" | "interrupt" | "terminate";
    };

const methodAcknowledgementKind = (
  method: NativeMethod,
):
  | "cleanup-known"
  | "pty-resized"
  | "pty-write-accepted"
  | "signal-delivered" => {
  switch (method) {
    case "terminal.input.write":
      return "pty-write-accepted";
    case "terminal.session.resize":
      return "pty-resized";
    case "terminal.session.signal":
      return "signal-delivered";
    case "terminal.session.close":
      return "cleanup-known";
  }
};

const operationForNativeMethod = (
  method: NativeMethod,
): "close" | "resize" | "signal" | "write" => {
  switch (method) {
    case "terminal.input.write":
      return "write";
    case "terminal.session.close":
      return "close";
    case "terminal.session.resize":
      return "resize";
    case "terminal.session.signal":
      return "signal";
  }
};

const requireNativeAcknowledgement = (
  mutation: LiveTerminalMutationRecord,
  acknowledgement: NativeAcknowledgement,
): void => {
  const valid = validNativeAcknowledgement(
    nativeMethod(mutation.method),
    mutation,
    acknowledgement,
  );
  if (!valid) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The native Terminal acknowledgement does not match its durable intent.",
    );
  }
};

const validWriteAcknowledgement = (
  mutation: LiveTerminalMutationRecord,
  acknowledgement: NativeAcknowledgement,
): boolean =>
  acknowledgement.fact === "pty_master_all_bytes_accepted" &&
  acknowledgement.acceptedBytes === mutation.inputByteLength &&
  acknowledgement.byteLength === mutation.inputByteLength &&
  acknowledgement.inputId === mutation.inputId &&
  acknowledgement.inputSequence === mutation.inputSequence &&
  acknowledgement.sha256 === mutation.inputDigest;

const validNativeAcknowledgement = (
  method: NativeMethod,
  mutation: LiveTerminalMutationRecord,
  acknowledgement: NativeAcknowledgement,
): boolean => {
  switch (method) {
    case "terminal.input.write":
      return validWriteAcknowledgement(mutation, acknowledgement);
    case "terminal.session.resize":
      return (
        acknowledgement.fact === "tiocswinsz_succeeded" &&
        acknowledgement.columns === mutation.resizeColumns &&
        acknowledgement.rows === mutation.resizeRows
      );
    case "terminal.session.signal":
      return (
        acknowledgement.fact === "tiocsig_succeeded" &&
        acknowledgement.signal === mutation.signalName
      );
    case "terminal.session.close":
      return (
        acknowledgement.fact === "known_identity_members_complete" &&
        acknowledgement.unknownSurvivorExclusion === "unavailable"
      );
  }
};

const insertCleanupEvent = (
  database: DatabaseSync,
  terminal: LiveTerminalSession,
  recordedAt: string,
): LiveTerminalSession => {
  const cursor = advanceLiveTerminalSqliteInteger(terminal.eventHead);
  database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, metadata_json,
        recorded_at
      ) VALUES (?, ?, ?, 'cleanup', ?, ?)`,
    )
    .run(
      terminal.id,
      cursor,
      terminal.generation,
      JSON.stringify({ cleanup: terminal.cleanup }),
      recordedAt,
    );
  return readLiveTerminalSession(database, terminal.id);
};

type NativePostconditionInput = {
  readonly acknowledgement: NativeAcknowledgement;
  readonly method: NativeMethod;
  readonly projected: LiveTerminalSession;
  readonly recordedAt: string;
  readonly session: LiveTerminalSession;
};

const applyResizeAcknowledgement = (
  database: DatabaseSync,
  input: NativePostconditionInput,
): boolean => {
  if (
    input.method !== "terminal.session.resize" ||
    input.acknowledgement.fact !== "tiocswinsz_succeeded"
  )
    return false;
  database
    .prepare(
      `UPDATE terminal_live_sessions SET columns = ?, rows = ?,
        revision = ?, updated_at = ? WHERE terminal_id = ?`,
    )
    .run(
      input.acknowledgement.columns,
      input.acknowledgement.rows,
      BigInt(input.projected.revision),
      input.recordedAt,
      input.session.id,
    );
  return true;
};

const applyCloseAcknowledgement = (
  database: DatabaseSync,
  input: NativePostconditionInput,
): LiveTerminalSession => {
  transitionLiveTerminalSession(input.session.state, "exited");
  const exitedRevision = advanceLiveTerminalSqliteInteger(
    input.session.revision,
  );
  database
    .prepare(
      `UPDATE terminal_live_sessions SET state = 'exited',
        exit_signal = 'hangup', exit_observed_at = ?,
        revision = ?, updated_at = ? WHERE terminal_id = ?`,
    )
    .run(input.recordedAt, exitedRevision, input.recordedAt, input.session.id);
  lifecycleEvent(database, input.session, input.recordedAt);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET cleanup_state = 'known_identity_members_complete',
         revision = ?, updated_at = ? WHERE terminal_id = ?`,
    )
    .run(BigInt(input.projected.revision), input.recordedAt, input.session.id);
  return insertCleanupEvent(
    database,
    readLiveTerminalSession(database, input.session.id),
    input.recordedAt,
  );
};

const applyNativeAcknowledgedPostcondition = (
  database: DatabaseSync,
  input: NativePostconditionInput,
): LiveTerminalSession => {
  if (input.method === "terminal.session.close")
    return applyCloseAcknowledgement(database, input);
  applyResizeAcknowledgement(database, input);
  return readLiveTerminalSession(database, input.session.id);
};

export type LiveTerminalNativeMutationResult =
  | LiveTerminalCloseResult
  | LiveTerminalResizeResult
  | LiveTerminalSignalResult
  | LiveTerminalWriteResult;

const nativeResultSchema = (method: NativeMethod) => {
  switch (method) {
    case "terminal.input.write":
      return liveTerminalWriteResultSchema;
    case "terminal.session.close":
      return liveTerminalCloseResultSchema;
    case "terminal.session.resize":
      return liveTerminalResizeResultSchema;
    case "terminal.session.signal":
      return liveTerminalSignalResultSchema;
  }
};

const nativeMethod = (method: string): NativeMethod => {
  const activated = Schema.decodeUnknownSync(activatedMutationMethodSchema)(
    method,
  );
  if (
    activated !== "terminal.input.write" &&
    activated !== "terminal.session.close" &&
    activated !== "terminal.session.resize" &&
    activated !== "terminal.session.signal"
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The native Terminal mutation method is invalid.",
    );
  }
  return activated;
};

const decodeNativeDuplicate = (
  method: NativeMethod,
  persisted: PersistedCommandResult,
): LiveTerminalNativeMutationResult => {
  const schema = nativeResultSchema(method);
  const decoded = schema.parse(JSON.parse(persisted.resultJson));
  return decoded.outcome === "acknowledged"
    ? schema.parse({
        ...decoded,
        receipt: { ...decoded.receipt, delivery: "duplicate" },
      })
    : decoded;
};

const nativeReceiptCommon = (
  input: {
    readonly mutation: LiveTerminalMutationRecord;
    readonly terminalRevision: string;
  },
  nativeOperationSequence: number,
) => ({
  capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
  commandId: input.mutation.commandId,
  mutationSequence: input.mutation.mutationSequence,
  nativeOperationSequence,
  terminalGeneration: input.mutation.generation,
  terminalId: input.mutation.terminalId,
  terminalRevision: input.terminalRevision,
});

type NativeReceiptInput = {
  readonly acknowledgement: NativeAcknowledgement;
  readonly method: NativeMethod;
  readonly mutation: LiveTerminalMutationRecord;
  readonly terminalRevision: string;
};

const writeReceiptFields = (
  input: NativeReceiptInput,
  common: ReturnType<typeof nativeReceiptCommon>,
) =>
  input.acknowledgement.fact === "pty_master_all_bytes_accepted"
    ? {
        ...common,
        method: "terminal.input.write" as const,
        nativeAcknowledgement: input.acknowledgement,
        operation: "write" as const,
      }
    : undefined;

const closeReceiptFields = (
  input: NativeReceiptInput,
  common: ReturnType<typeof nativeReceiptCommon>,
) =>
  input.acknowledgement.fact === "known_identity_members_complete"
    ? {
        ...common,
        method: "terminal.session.close" as const,
        nativeAcknowledgement: input.acknowledgement,
        operation: "close" as const,
      }
    : undefined;

const resizeReceiptFields = (
  input: NativeReceiptInput,
  common: ReturnType<typeof nativeReceiptCommon>,
) =>
  input.acknowledgement.fact === "tiocswinsz_succeeded"
    ? {
        ...common,
        method: "terminal.session.resize" as const,
        nativeAcknowledgement: input.acknowledgement,
        operation: "resize" as const,
      }
    : undefined;

const signalReceiptFields = (
  input: NativeReceiptInput,
  common: ReturnType<typeof nativeReceiptCommon>,
) =>
  input.acknowledgement.fact === "tiocsig_succeeded"
    ? {
        ...common,
        method: "terminal.session.signal" as const,
        nativeAcknowledgement: input.acknowledgement,
        operation: "signal" as const,
      }
    : undefined;

const exactNativeReceiptFields = (
  input: NativeReceiptInput,
  common: ReturnType<typeof nativeReceiptCommon>,
) => {
  let fields;
  switch (input.method) {
    case "terminal.input.write":
      fields = writeReceiptFields(input, common);
      break;
    case "terminal.session.close":
      fields = closeReceiptFields(input, common);
      break;
    case "terminal.session.resize":
      fields = resizeReceiptFields(input, common);
      break;
    case "terminal.session.signal":
      fields = signalReceiptFields(input, common);
  }
  if (fields !== undefined) return fields;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The native Terminal receipt acknowledgement is invalid.",
  );
};

const makeNativeReceipt = (
  persisted: PersistedCommandResult,
  input: NativeReceiptInput,
) => {
  const nativeOperationSequence = input.mutation.nativeOperationSequence;
  if (nativeOperationSequence === null) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The native Terminal receipt sequence is unavailable.",
    );
  }
  const common = nativeReceiptCommon(input, nativeOperationSequence);
  return makeReceipt(persisted, exactNativeReceiptFields(input, common));
};

type AcknowledgeNativeInput = {
  readonly acknowledgement: NativeAcknowledgement;
  readonly commandId: string;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const readAcknowledgableNativeMutation = (
  database: DatabaseSync,
  input: AcknowledgeNativeInput,
) => {
  const mutation = readLiveTerminalMutation(database, input.commandId);
  const method = nativeMethod(mutation.method);
  if (mutation.requestDigest !== input.requestDigest)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Terminal mutation request digest changed.",
    );
  if (
    mutation.dispatchState !== "attempted" ||
    mutation.nativeOperationSequence === null
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The native Terminal acknowledgement is stale.",
      true,
    );
  requireNativeAcknowledgement(mutation, input.acknowledgement);
  return { method, mutation };
};

const projectClosedTerminal = (
  input: AcknowledgeNativeInput,
  previous: LiveTerminalSession,
): LiveTerminalSession =>
  liveTerminalSessionSchema.parse({
    ...previous,
    cleanup: {
      semantic: "known_identity_members_complete",
      state: "known_identity_members_complete",
      unknownSurvivorExclusion: "unavailable",
    },
    eventHead: String(advanceLiveTerminalSqliteInteger(previous.eventHead, 2)),
    exit: { observedAt: input.recordedAt, signal: "hangup" },
    revision: String(advanceLiveTerminalSqliteInteger(previous.revision, 2)),
    state: "exited",
    updatedAt: input.recordedAt,
  });

const projectNativeAcknowledgement = (
  input: AcknowledgeNativeInput,
  method: NativeMethod,
  previous: LiveTerminalSession,
): LiveTerminalSession => {
  if (
    method === "terminal.session.resize" &&
    input.acknowledgement.fact === "tiocswinsz_succeeded"
  )
    return liveTerminalSessionSchema.parse({
      ...previous,
      revision: String(advanceLiveTerminalSqliteInteger(previous.revision)),
      updatedAt: input.recordedAt,
      viewport: {
        columns: input.acknowledgement.columns,
        rows: input.acknowledgement.rows,
      },
    });
  if (method !== "terminal.session.close") return previous;
  return projectClosedTerminal(input, previous);
};

const pseudoNativePersistedResult = (
  input: AcknowledgeNativeInput,
  context: {
    readonly method: NativeMethod;
    readonly mutation: LiveTerminalMutationRecord;
    readonly receiptId: string;
  },
): PersistedCommandResult => ({
  actorId: LOCAL_USER_ACTOR_ID,
  aggregateRevision: "0",
  createdAt: input.recordedAt,
  duplicate: false,
  eventCursor: "0",
  method: context.method,
  receiptId: context.receiptId,
  resultJson: "{}",
  targetId: context.mutation.terminalId,
  targetType: "terminal",
});

const nativeResultPayload = (
  input: AcknowledgeNativeInput,
  context: {
    readonly method: NativeMethod;
    readonly projected: LiveTerminalSession;
    readonly receipt: ReturnType<typeof makeNativeReceipt>;
  },
) => ({
  ...(context.method === "terminal.input.write" &&
  input.acknowledgement.fact === "pty_master_all_bytes_accepted"
    ? {
        acceptedBytes: input.acknowledgement.acceptedBytes,
        inputId: input.acknowledgement.inputId,
        inputSequence: input.acknowledgement.inputSequence,
      }
    : {}),
  method: context.method,
  outcome: "acknowledged",
  receipt: context.receipt,
  terminal: context.projected,
});

type PreparedNativeAcknowledgement = {
  readonly method: NativeMethod;
  readonly mutation: LiveTerminalMutationRecord;
  readonly previous: LiveTerminalSession;
  readonly projected: LiveTerminalSession;
  readonly receiptId: string;
  readonly result: LiveTerminalNativeMutationResult;
};

const makePreparedNativeResult = (
  input: AcknowledgeNativeInput,
  context: Omit<PreparedNativeAcknowledgement, "result">,
): LiveTerminalNativeMutationResult => {
  const receipt = makeNativeReceipt(
    pseudoNativePersistedResult(input, {
      method: context.method,
      mutation: context.mutation,
      receiptId: context.receiptId,
    }),
    {
      acknowledgement: input.acknowledgement,
      method: context.method,
      mutation: context.mutation,
      terminalRevision: context.projected.revision,
    },
  );
  return nativeResultSchema(context.method).parse(
    nativeResultPayload(input, {
      method: context.method,
      projected: context.projected,
      receipt,
    }),
  );
};

const prepareNativeAcknowledgement = (
  database: DatabaseSync,
  input: AcknowledgeNativeInput,
): PreparedNativeAcknowledgement => {
  const authority = readAcknowledgableNativeMutation(database, input);
  const previous = readLiveTerminalSession(
    database,
    authority.mutation.terminalId,
  );
  const projected = projectNativeAcknowledgement(
    input,
    authority.method,
    previous,
  );
  const receiptId = newId("receipt");
  const context = { ...authority, previous, projected, receiptId };
  return {
    ...context,
    result: makePreparedNativeResult(input, context),
  };
};

const persistNativeAcknowledgement = (
  database: DatabaseSync,
  input: AcknowledgeNativeInput,
  prepared: PreparedNativeAcknowledgement,
): void => {
  updateAcknowledgedMutation(database, {
    ...(input.acknowledgement.fact === "pty_master_all_bytes_accepted"
      ? { acknowledgedByteLength: input.acknowledgement.acceptedBytes }
      : {}),
    acknowledgement: input.acknowledgement,
    acknowledgementKind: methodAcknowledgementKind(prepared.method),
    commandId: prepared.mutation.commandId,
    recordedAt: input.recordedAt,
  });
  const actual = applyNativeAcknowledgedPostcondition(database, {
    acknowledgement: input.acknowledgement,
    method: prepared.method,
    projected: prepared.projected,
    recordedAt: input.recordedAt,
    session: prepared.previous,
  });
  if (JSON.stringify(actual) === JSON.stringify(prepared.projected)) return;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The native Terminal postcondition is invalid.",
  );
};

const commitNativeAcknowledgement = (
  database: DatabaseSync,
  input: AcknowledgeNativeInput,
  prepared: PreparedNativeAcknowledgement,
): PersistedCommandResult =>
  commitCommandWithReceiptMutation({
    database,
    input: commandForResult({
      commandId: prepared.mutation.commandId,
      expectedRevision: BigInt(prepared.mutation.mutationSequence - 1),
      method: prepared.method,
      requestDigest: input.requestDigest,
      result: prepared.result,
      terminalId: prepared.mutation.terminalId,
    }),
    mutateAfterReceipt: () => {
      persistNativeAcknowledgement(database, input, prepared);
    },
    receiptId: prepared.receiptId,
    recordedAt: input.recordedAt,
  });

export const acknowledgeLiveTerminalNativeMutation = (
  database: DatabaseSync,
  input: AcknowledgeNativeInput,
): LiveTerminalNativeMutationResult => {
  const mutation = readLiveTerminalMutation(database, input.commandId);
  const method = nativeMethod(mutation.method);
  const existing = findPersistedCommand(database, {
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: input.commandId,
    method,
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) return decodeNativeDuplicate(method, existing);
  const prepared = prepareNativeAcknowledgement(database, input);
  const persisted = commitNativeAcknowledgement(database, input, prepared);
  return persisted.duplicate
    ? decodeNativeDuplicate(method, persisted)
    : prepared.result;
};

const writeUnknownFields = (mutation: LiveTerminalMutationRecord) => {
  if (
    mutation.method !== "terminal.input.write" ||
    mutation.inputByteLength === null ||
    mutation.inputId === null ||
    mutation.inputSequence === null ||
    mutation.inputDigest === null
  ) {
    return {};
  }
  return {
    byteLength: mutation.inputByteLength,
    inputId: mutation.inputId,
    inputSequence: mutation.inputSequence,
    sha256: mutation.inputDigest,
  };
};

type RecordNativeUnknownInput = {
  readonly commandId: string;
  /** Why the host failed, when it said; kept on a Terminal it disconnects. */
  readonly failure?: LiveTerminalFailure;
  readonly reason:
    | "deadline_exceeded"
    | "host_failed"
    | "interrupted"
    | "native_acknowledgement_lost"
    | "transport_failed";
  readonly recordedAt: string;
  readonly requestDigest: string;
  readonly settlement?: {
    readonly cleanup: "known_identity_members_complete" | "unknown";
    readonly exit:
      | { readonly code: null | number; readonly signal: null | string }
      | { readonly failed: true };
  };
};

const isNativeUnknownMutation = (
  mutation: LiveTerminalMutationRecord,
  method: typeof activatedMutationMethodSchema.Type,
): boolean =>
  (mutation.dispatchState === "dispatching" ||
    mutation.dispatchState === "attempted") &&
  mutation.nativeOperationSequence !== null &&
  method !== "terminal.controller.request" &&
  method !== "terminal.controller.acquire" &&
  method !== "terminal.controller.release";

const readUnknownMutationAuthority = (
  database: DatabaseSync,
  input: RecordNativeUnknownInput,
) => {
  const mutation = readLiveTerminalMutation(database, input.commandId);
  const method = Schema.decodeUnknownSync(activatedMutationMethodSchema)(
    mutation.method,
  );
  if (mutation.requestDigest !== input.requestDigest)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Terminal mutation request digest changed.",
    );
  if (!isNativeUnknownMutation(mutation, method))
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The native Terminal unknown outcome is stale.",
      true,
    );
  return {
    current: readLiveTerminalSession(database, mutation.terminalId),
    method,
    mutation,
  };
};

type NativeUnknownAuthority = ReturnType<typeof readUnknownMutationAuthority>;

const unknownLeaseRowSchema = Schema.Struct({
  id: Schema.String,
  revision: Schema.String,
});
const decodeUnknownLeaseRow = storedRowDecoder(unknownLeaseRowSchema, {
  key: "lease_id",
  table: "terminal_live_controller_leases",
});

const readUnknownActiveLeases = (
  database: DatabaseSync,
  authority: NativeUnknownAuthority,
) =>
  database
    .prepare(
      `SELECT lease_id AS id, CAST(revision AS TEXT) AS revision
       FROM terminal_live_controller_leases
       WHERE terminal_id = ? AND generation = ? AND state = 'active'`,
    )
    .all(authority.mutation.terminalId, authority.mutation.generation)
    .map((row) => {
      const lease = decodeUnknownLeaseRow(row);
      return {
        id: lease.id,
        revision: advanceLiveTerminalSqliteInteger(lease.revision),
      };
    });

const unknownControllerRequestSchema = Schema.Struct({
  id: Schema.String,
  state: Schema.Literals(["pending", "ready"]),
});
const decodeUnknownControllerRequest = storedRowDecoder(
  unknownControllerRequestSchema,
  { key: "controller_request_id", table: "terminal_live_controller_requests" },
);

type UnknownControllerRequest = typeof unknownControllerRequestSchema.Type;

const readUnknownControllerRequests = (
  database: DatabaseSync,
  authority: NativeUnknownAuthority,
): readonly UnknownControllerRequest[] =>
  database
    .prepare(
      `SELECT controller_request_id AS id, state
       FROM terminal_live_controller_requests
       WHERE terminal_id = ? AND generation = ?
         AND state IN ('pending', 'ready')`,
    )
    .all(authority.mutation.terminalId, authority.mutation.generation)
    .map((row) => decodeUnknownControllerRequest(row));

const makeNativeUnknownResult = (
  authority: NativeUnknownAuthority,
): LiveTerminalMutationOutcomeUnknown => {
  const { method, mutation } = authority;
  return liveTerminalMutationOutcomeUnknownSchema.parse({
    capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
    commandId: mutation.commandId,
    ...writeUnknownFields(mutation),
    method,
    mutationSequence: mutation.mutationSequence,
    nativeOperationSequence: mutation.nativeOperationSequence,
    operation:
      method === "terminal.create"
        ? "create"
        : operationForNativeMethod(nativeMethod(method)),
    outcome: "outcome_unknown",
    reconciliation: "terminal.mutation.reconcile-required",
    replay: "forbidden",
    terminalGeneration: mutation.generation,
    terminalId: mutation.terminalId,
  });
};

const isCleanCreateCompensation = (
  input: RecordNativeUnknownInput,
  authority: NativeUnknownAuthority,
): boolean =>
  authority.method === "terminal.create" &&
  authority.mutation.dispatchState === "attempted" &&
  input.reason === "native_acknowledgement_lost" &&
  input.settlement?.cleanup === "known_identity_members_complete" &&
  !("failed" in input.settlement.exit);

const updateCleanCreateSession = (
  database: DatabaseSync,
  context: {
    readonly input: RecordNativeUnknownInput;
    readonly observedExit: ReturnType<typeof liveTerminalExitProjection>;
    readonly sessionRevision: bigint;
    readonly terminalId: string;
  },
): void => {
  const { input, observedExit, sessionRevision, terminalId } = context;
  database
    .prepare(
      `UPDATE terminal_live_sessions SET state = 'exited',
        cleanup_state = 'known_identity_members_complete',
        cleanup_reason = NULL, cleanup_failure = NULL,
        exit_code = ?, exit_signal = ?,
        exit_observed_at = ?, revision = ?,
        updated_at = ? WHERE terminal_id = ? AND state = 'creating'`,
    )
    .run(
      observedExit.code ?? nullValue,
      observedExit.signal ?? nullValue,
      input.recordedAt,
      sessionRevision,
      input.recordedAt,
      terminalId,
    );
};

const compensateCleanCreate = (
  database: DatabaseSync,
  context: {
    readonly authority: NativeUnknownAuthority;
    readonly input: RecordNativeUnknownInput;
    readonly sessionRevision: bigint;
  },
): void => {
  const { authority, input, sessionRevision } = context;
  const exit = input.settlement?.exit;
  if (exit === undefined || "failed" in exit)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The failed Terminal create cleanup lacks an observed exit.",
    );
  const observedExit = liveTerminalExitProjection(exit, input.recordedAt);
  updateCleanCreateSession(database, {
    input,
    observedExit,
    sessionRevision,
    terminalId: authority.mutation.terminalId,
  });
  emitCleanCreateCompensation(database, {
    authority,
    input,
    observedExit,
  });
};

const emitCompensatedCleanup = (
  database: DatabaseSync,
  input: RecordNativeUnknownInput,
  authority: NativeUnknownAuthority,
): void => {
  const compensated = readLiveTerminalSession(
    database,
    authority.mutation.terminalId,
  );
  insertLiveTerminalObserverEvent(database, {
    generation: authority.mutation.generation,
    metadata: { cleanup: compensated.cleanup },
    recordedAt: input.recordedAt,
    terminalId: authority.mutation.terminalId,
    type: "cleanup",
  });
};

const emitCleanCreateCompensation = (
  database: DatabaseSync,
  context: {
    readonly authority: NativeUnknownAuthority;
    readonly input: RecordNativeUnknownInput;
    readonly observedExit: ReturnType<typeof liveTerminalExitProjection>;
  },
): void => {
  const { authority, input, observedExit } = context;
  createFailureCleanupLifecycleEvent(
    database,
    authority.current,
    input.recordedAt,
  );
  insertLiveTerminalObserverEvent(database, {
    generation: authority.mutation.generation,
    metadata: { exit: observedExit },
    recordedAt: input.recordedAt,
    terminalId: authority.mutation.terminalId,
    type: "exit",
  });
  emitCompensatedCleanup(database, input, authority);
};

const unknownCleanupReason = (
  reason: RecordNativeUnknownInput["reason"],
):
  | "cleanup_deadline"
  | "containment_lost"
  | "host_failed"
  | "native_acknowledgement_lost" => {
  switch (reason) {
    case "native_acknowledgement_lost":
      return "native_acknowledgement_lost";
    case "deadline_exceeded":
      return "cleanup_deadline";
    case "interrupted":
      return "containment_lost";
    case "host_failed":
    case "transport_failed":
      return "host_failed";
  }
};

const disconnectUnknownTerminal = (
  database: DatabaseSync,
  context: {
    readonly authority: NativeUnknownAuthority;
    readonly input: RecordNativeUnknownInput;
    readonly sessionRevision: bigint;
  },
): void => {
  const { authority, input, sessionRevision } = context;
  database
    .prepare(
      `UPDATE terminal_live_sessions SET state = 'disconnected',
        cleanup_state = 'unknown', cleanup_reason = ?, cleanup_failure = ?,
        revision = ?, updated_at = ? WHERE terminal_id = ?`,
    )
    .run(
      unknownCleanupReason(input.reason),
      input.failure === undefined ? nullValue : JSON.stringify(input.failure),
      sessionRevision,
      input.recordedAt,
      authority.mutation.terminalId,
    );
  lifecycleEvent(database, authority.current, input.recordedAt);
};

type UnknownMutationChangeContext = {
  readonly authority: NativeUnknownAuthority;
  readonly input: RecordNativeUnknownInput;
};

const reserveUnknownMutationEvents = (
  database: DatabaseSync,
  context: UnknownMutationChangeContext,
  leaseCount: number,
): void => {
  const { authority, input } = context;
  const requiredSlots = isCleanCreateCompensation(input, authority)
    ? 3
    : leaseCount + 1;
  const gapRequired = liveTerminalRetentionInternals.reserveEventSlots(
    database,
    {
      gapAlreadyRequired: false,
      maximumEvents:
        liveTerminalRetentionInternals.productionPolicy.maximumEvents,
      requiredSlots,
      terminalId: authority.mutation.terminalId,
    },
  );
  if (gapRequired)
    liveTerminalRetentionInternals.insertGap(
      database,
      authority.mutation.terminalId,
      input.recordedAt,
    );
};

const updateUnknownMutationLease = (
  database: DatabaseSync,
  context: UnknownMutationChangeContext,
  lease: ReturnType<typeof readUnknownActiveLeases>[number],
): void => {
  const { authority, input } = context;
  const state = transitionControllerLease("active", { type: "revoke" });
  database
    .prepare(
      `UPDATE terminal_live_controller_leases SET state = ?,
      revision = ?, updated_at = ?
     WHERE lease_id = ? AND terminal_id = ? AND generation = ?
       AND state = 'active'`,
    )
    .run(
      state,
      lease.revision,
      input.recordedAt,
      lease.id,
      authority.mutation.terminalId,
      authority.mutation.generation,
    );
};

const emitUnknownMutationLeaseRevoked = (
  database: DatabaseSync,
  context: UnknownMutationChangeContext,
  leaseId: string,
): void => {
  const { authority, input } = context;
  insertLiveTerminalObserverEvent(database, {
    generation: authority.mutation.generation,
    metadata: {
      capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
      leaseId,
      reason: "policy",
    },
    recordedAt: input.recordedAt,
    terminalId: authority.mutation.terminalId,
    type: "controller-revoked",
  });
};

const denyUnknownControllerRequest = (
  database: DatabaseSync,
  input: RecordNativeUnknownInput,
  request: UnknownControllerRequest,
): void => {
  const state = transitionControllerRequest(request.state, { type: "deny" });
  database
    .prepare(
      `UPDATE terminal_live_controller_requests
       SET state = ?, position = NULL, denial_reason = 'policy', updated_at = ?
       WHERE controller_request_id = ? AND state = ?`,
    )
    .run(state, input.recordedAt, request.id, request.state);
};

const revokeUnknownControllerAuthority = (
  database: DatabaseSync,
  input: RecordNativeUnknownInput,
  authority: NativeUnknownAuthority,
): void => {
  const leases = readUnknownActiveLeases(database, authority);
  const requests = readUnknownControllerRequests(database, authority);
  const context = { authority, input };
  reserveUnknownMutationEvents(database, context, leases.length);
  leases.forEach((lease) => {
    updateUnknownMutationLease(database, context, lease);
    emitUnknownMutationLeaseRevoked(database, context, lease.id);
  });
  requests.forEach((request) => {
    denyUnknownControllerRequest(database, input, request);
  });
};

const persistUnknownMutation = (
  database: DatabaseSync,
  input: RecordNativeUnknownInput,
  authority: NativeUnknownAuthority,
): void => {
  revokeUnknownControllerAuthority(database, input, authority);
  database
    .prepare(
      `UPDATE terminal_live_mutations SET dispatch_state = 'outcome_unknown',
        unknown_reason = ?, updated_at = ? WHERE command_id = ?`,
    )
    .run(input.reason, input.recordedAt, authority.mutation.commandId);
  const sessionRevision = advanceLiveTerminalSqliteInteger(
    authority.current.revision,
  );
  if (isCleanCreateCompensation(input, authority))
    compensateCleanCreate(database, { authority, input, sessionRevision });
  else if (
    transitionLiveTerminalRecovery(authority.current, false) ===
    "disconnectedUnknown"
  )
    disconnectUnknownTerminal(database, { authority, input, sessionRevision });
};

const commitNativeUnknown = (
  database: DatabaseSync,
  context: {
    readonly authority: NativeUnknownAuthority;
    readonly input: RecordNativeUnknownInput;
    readonly result: LiveTerminalMutationOutcomeUnknown;
  },
): PersistedCommandResult => {
  const { authority, input, result } = context;
  return commitCommandWithReceiptMutation({
    database,
    input: commandForResult({
      commandId: authority.mutation.commandId,
      expectedRevision: BigInt(authority.mutation.mutationSequence - 1),
      method: authority.method,
      requestDigest: input.requestDigest,
      result,
      terminalId: authority.mutation.terminalId,
    }),
    mutateAfterReceipt: () => {
      persistUnknownMutation(database, input, authority);
    },
    receiptId: newId("receipt"),
    recordedAt: input.recordedAt,
  });
};

const findNativeUnknownDuplicate = (
  database: DatabaseSync,
  input: RecordNativeUnknownInput,
): PersistedCommandResult | undefined => {
  const mutation = readLiveTerminalMutation(database, input.commandId);
  const method = Schema.decodeUnknownSync(activatedMutationMethodSchema)(
    mutation.method,
  );
  if (mutation.requestDigest !== input.requestDigest)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Terminal mutation request digest changed.",
    );
  return findPersistedCommand(database, {
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: input.commandId,
    method,
    requestDigest: input.requestDigest,
  });
};

export const recordLiveTerminalNativeOutcomeUnknown = (
  database: DatabaseSync,
  input: RecordNativeUnknownInput,
): LiveTerminalMutationOutcomeUnknown => {
  const existing = findNativeUnknownDuplicate(database, input);
  if (existing !== undefined)
    return liveTerminalMutationOutcomeUnknownSchema.parse(
      JSON.parse(existing.resultJson),
    );
  const authority = readUnknownMutationAuthority(database, input);
  const result = makeNativeUnknownResult(authority);
  const persisted = commitNativeUnknown(database, {
    authority,
    input,
    result,
  });
  return persisted.duplicate
    ? liveTerminalMutationOutcomeUnknownSchema.parse(
        JSON.parse(persisted.resultJson),
      )
    : result;
};

export { type ActivatedMutationMethod } from "../live/index.js";
