import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  VOICE_PI_RELAY_PROOF_TTL_MS,
  VOICE_SCHEMA_VERSION,
  type VoicePiRelayParameters,
  voicePiRelayParametersSchema,
  type VoicePiRelayPreviewParameters,
  voicePiRelayPreviewParametersSchema,
  type VoicePiRelayPreviewResult,
  voicePiRelayPreviewResultSchema,
  type VoicePiRelayReconcileResult,
  voicePiRelayReconcileResultSchema,
  type VoicePiRelayResult,
  voicePiRelayResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/codec.js";
import {
  readWorkspaceContext,
  showActiveWorkspaceContext,
} from "../project-workspace/storage/context.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import {
  commitCommandWithMutation,
  getPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal.js";

import { voicePiRelayBodyIntentDigest } from "./request-digest.js";

export const VOICE_PI_RELAY_METHOD = "voice.pi.relay" as const;
export const VOICE_PI_RELAY_AGGREGATE_TYPE = "voice-pi-relay" as const;

export type VoicePiRelayPhase =
  "acknowledged" | "dispatching" | "outcome-unknown" | "prepared";

export type VoicePiRelayCommand =
  | {
      readonly delivery: "duplicate" | "new";
      readonly phase: Exclude<VoicePiRelayPhase, "acknowledged">;
    }
  | {
      readonly phase: "acknowledged";
      readonly result: VoicePiRelayResult;
    };

export type VoicePiRelayClaim =
  | {
      readonly commandId: string;
      readonly kind: "claimed";
      readonly piSessionId: string;
    }
  | {
      readonly commandId: string;
      readonly kind: "not-dispatchable";
      readonly phase: VoicePiRelayPhase;
    };

type PreviewVoicePiRelayInput = {
  readonly actorId: string;
  readonly parameters: VoicePiRelayPreviewParameters;
  readonly proof: string;
};

type PrepareVoicePiRelayInput = {
  readonly actorId: string;
  readonly parameters: VoicePiRelayParameters;
  readonly requestDigest: string;
};

type RelaySnapshot = {
  readonly activationCommandId: string;
  readonly contextRevision: string;
  readonly piSessionId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly workspaceRevision: string;
};

type RelayRecord = Omit<RelaySnapshot, "activationCommandId"> & {
  readonly actorId: string;
  readonly commandId: string;
  readonly inputDigest: string;
  readonly phase: VoicePiRelayPhase;
  readonly requestDigest: string;
};

type PreviewRecord = RelaySnapshot & {
  readonly actorId: string;
  readonly bodyIntentDigest: string;
  readonly commandId: string;
  readonly consumedAt?: string;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly method: typeof VOICE_PI_RELAY_METHOD;
  readonly proofDigest: string;
};

const MAXIMUM_IN_FLIGHT_RELAYS = 1024;
const privateIdentifierSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);
const digestSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const proofSchema = Schema.String.check(
  Schema.isLengthBetween(43, 43),
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
);
const prepareInputSchema = Schema.Struct({
  actorId: privateIdentifierSchema,
  requestDigest: digestSchema,
});
const previewInputSchema = Schema.Struct({
  actorId: privateIdentifierSchema,
  proof: proofSchema,
});
const decodePrepareInput = Schema.decodeUnknownSync(prepareInputSchema);
const decodePreviewInput = Schema.decodeUnknownSync(previewInputSchema);
const phaseSchema = Schema.Literals([
  "acknowledged",
  "dispatching",
  "outcome-unknown",
  "prepared",
]);
const relayRecordSchema = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  contextRevision: Schema.BigInt,
  inputDigest: Schema.String,
  phase: phaseSchema,
  piSessionId: Schema.String,
  requestDigest: Schema.String,
  sessionId: Schema.String,
  workspaceId: Schema.String,
  workspaceRevision: Schema.BigInt,
});
const previewRecordSchema = Schema.Struct({
  activationCommandId: Schema.String,
  actorId: Schema.String,
  bodyIntentDigest: Schema.String,
  commandId: Schema.String,
  consumedAt: Schema.NullOr(Schema.String),
  contextRevision: Schema.BigInt,
  expiresAt: Schema.String,
  expiresAtMs: Schema.BigInt,
  method: Schema.Literal(VOICE_PI_RELAY_METHOD),
  piSessionId: Schema.String,
  proofDigest: Schema.String,
  sessionId: Schema.String,
  workspaceId: Schema.String,
  workspaceRevision: Schema.BigInt,
});
const relayIdentityRowSchema = Schema.Struct({ commandId: Schema.String });
const eligiblePiSessionSchema = Schema.Struct({
  activationCommandId: Schema.String,
  piSessionId: Schema.String,
  sessionId: Schema.String,
});
const decodeEligiblePiSession = Schema.decodeUnknownSync(
  eligiblePiSessionSchema,
);
const decodeRelayRecord = Schema.decodeUnknownSync(relayRecordSchema);
const decodePreviewRecord = Schema.decodeUnknownSync(previewRecordSchema);
const decodeRelayIdentityRow = Schema.decodeUnknownSync(relayIdentityRowSchema);

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const authorityConflict = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("storage_conflict", message, true);

const proofDigest = (proof: string): string =>
  createHash("sha256").update(proof).digest("hex");

const requireRecordedAtMilliseconds = (recordedAt: string): number => {
  const value = Date.parse(recordedAt);
  if (!Number.isSafeInteger(value))
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The voice Pi relay clock is invalid.",
    );
  return value;
};

const requireWorkspaceAuthority = (
  database: DatabaseSync,
  parameters: VoicePiRelayPreviewParameters,
) => {
  const active = showActiveWorkspaceContext(database);
  if (active.workspace.id !== parameters.workspaceId)
    throw authorityConflict(
      "The active Workspace changed before the Pi relay was accepted.",
    );
  const current = readWorkspaceContext(database, parameters.workspaceId);
  if (
    current.workspace.state !== "ready" ||
    current.workspace.revision !== parameters.expectedWorkspaceRevision
  )
    throw authorityConflict(
      "The Workspace changed before the Pi relay was accepted.",
    );
  if (current.context.contextRevision !== parameters.expectedContextRevision)
    throw authorityConflict(
      "The Workspace context changed before the Pi relay was accepted.",
    );
  return current;
};

const readOnlyEligiblePiSession = (
  database: DatabaseSync,
  workspaceId: string,
) => {
  const rows = database
    .prepare(
      `SELECT activation.command_id AS activationCommandId,
        activation.runtime_session_id AS piSessionId,
        sessions.session_id AS sessionId
       FROM sessions
       JOIN session_runtime_activations AS activation
         ON activation.session_id = sessions.session_id
       WHERE sessions.workspace_id = ?
         AND sessions.runtime = 'pi' AND sessions.profile = 'pi-rpc'
         AND sessions.state = 'running'
         AND activation.runtime = 'pi' AND activation.profile = 'pi-rpc'
         AND activation.status = 'ready'
         AND activation.runtime_session_id IS NOT NULL
       ORDER BY sessions.sequence LIMIT 2`,
    )
    .all(workspaceId)
    .map((row) => decodeEligiblePiSession(row));
  return rows.length === 1 ? rows[0] : undefined;
};

const validateAuthority = (
  database: DatabaseSync,
  parameters: VoicePiRelayPreviewParameters,
): RelaySnapshot => {
  const current = requireWorkspaceAuthority(database, parameters);
  const session = readOnlyEligiblePiSession(database, parameters.workspaceId);
  if (session === undefined)
    throw authorityConflict(
      "The active Workspace must have one exact running Pi Session.",
    );
  return {
    activationCommandId: session.activationCommandId,
    contextRevision: current.context.contextRevision,
    piSessionId: session.piSessionId,
    sessionId: session.sessionId,
    workspaceId: current.workspace.id,
    workspaceRevision: current.workspace.revision,
  };
};

const readRelay = (
  database: DatabaseSync,
  commandId: string,
): RelayRecord | undefined => {
  const row = statementWithBigInts(
    database,
    `SELECT actor_id AS actorId, command_id AS commandId,
      context_revision AS contextRevision, input_digest AS inputDigest,
      phase, request_digest AS requestDigest, pi_session_id AS piSessionId,
      session_id AS sessionId, workspace_id AS workspaceId,
      workspace_revision AS workspaceRevision
     FROM voice_pi_relays WHERE command_id = ?`,
  ).get(commandId);
  if (row === undefined) return undefined;
  const decoded = decodeRelayRecord(row);
  return {
    ...decoded,
    contextRevision: String(decoded.contextRevision),
    workspaceRevision: String(decoded.workspaceRevision),
  };
};

const readPreview = (
  database: DatabaseSync,
  commandId: string,
): PreviewRecord | undefined => {
  const row = statementWithBigInts(
    database,
    `SELECT activation_command_id AS activationCommandId,
      actor_id AS actorId, body_intent_digest AS bodyIntentDigest,
      command_id AS commandId, consumed_at AS consumedAt,
      context_revision AS contextRevision, expires_at AS expiresAt,
      expires_at_ms AS expiresAtMs, method, pi_session_id AS piSessionId,
      proof_digest AS proofDigest, session_id AS sessionId,
      workspace_id AS workspaceId, workspace_revision AS workspaceRevision
     FROM voice_pi_relay_previews WHERE command_id = ?`,
  ).get(commandId);
  if (row === undefined) return undefined;
  const decoded = decodePreviewRecord(row);
  const { consumedAt, ...rest } = decoded;
  return {
    ...rest,
    ...(consumedAt === null ? {} : { consumedAt }),
    contextRevision: String(decoded.contextRevision),
    expiresAtMs: Number(decoded.expiresAtMs),
    workspaceRevision: String(decoded.workspaceRevision),
  };
};

const requireRelay = (
  database: DatabaseSync,
  commandId: string,
): RelayRecord => {
  const record = readRelay(database, commandId);
  if (record !== undefined) return record;
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The voice Pi relay was not found.",
  );
};

const requirePreview = (
  database: DatabaseSync,
  commandId: string,
): PreviewRecord => {
  const preview = readPreview(database, commandId);
  if (preview !== undefined) return preview;
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The voice Pi relay preview was not found.",
  );
};

const previewResult = (
  preview: PreviewRecord,
  proof: string,
): VoicePiRelayPreviewResult =>
  voicePiRelayPreviewResultSchema.parse({
    commandId: preview.commandId,
    contextRevision: preview.contextRevision,
    expiresAt: preview.expiresAt,
    method: "voice.pi.relay.preview",
    proof,
    releaseQualified: false,
    schemaVersion: VOICE_SCHEMA_VERSION,
    sessionId: preview.sessionId,
    workspaceId: preview.workspaceId,
    workspaceRevision: preview.workspaceRevision,
  });

const samePreviewIntent = (
  preview: PreviewRecord,
  actorId: string,
  parameters: VoicePiRelayPreviewParameters,
  snapshot: RelaySnapshot,
): boolean =>
  preview.actorId === actorId &&
  preview.method === VOICE_PI_RELAY_METHOD &&
  preview.bodyIntentDigest === voicePiRelayBodyIntentDigest(parameters.body) &&
  preview.workspaceId === parameters.workspaceId &&
  preview.workspaceRevision === parameters.expectedWorkspaceRevision &&
  preview.contextRevision === parameters.expectedContextRevision &&
  preview.sessionId === snapshot.sessionId &&
  preview.piSessionId === snapshot.piSessionId &&
  preview.activationCommandId === snapshot.activationCommandId;

const upsertPreview = (input: {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly parameters: VoicePiRelayPreviewParameters;
  readonly proof: string;
  readonly recordedAt: string;
  readonly snapshot: RelaySnapshot;
}): void => {
  input.database
    .prepare(
      `INSERT INTO voice_pi_relay_previews(
        command_id, actor_id, method, body_intent_digest, proof_digest,
        workspace_id, workspace_revision, context_revision, session_id,
        pi_session_id, activation_command_id, expires_at, expires_at_ms,
        consumed_at, consumed_at_ms, created_at, updated_at
      ) VALUES (?, ?, 'voice.pi.relay', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        NULL, NULL, ?, ?)
      ON CONFLICT(command_id) DO UPDATE SET
        proof_digest = excluded.proof_digest,
        expires_at = excluded.expires_at,
        expires_at_ms = excluded.expires_at_ms,
        updated_at = excluded.updated_at`,
    )
    .run(
      input.parameters.commandId,
      input.actorId,
      voicePiRelayBodyIntentDigest(input.parameters.body),
      proofDigest(input.proof),
      input.snapshot.workspaceId,
      BigInt(input.snapshot.workspaceRevision),
      BigInt(input.snapshot.contextRevision),
      input.snapshot.sessionId,
      input.snapshot.piSessionId,
      input.snapshot.activationCommandId,
      input.expiresAt,
      input.expiresAtMs,
      input.recordedAt,
      input.recordedAt,
    );
};

export const previewVoicePiRelay = (
  database: DatabaseSync,
  rawInput: PreviewVoicePiRelayInput,
  recordedAt: string,
): VoicePiRelayPreviewResult => {
  const parsed = decodePreviewInput(rawInput);
  const parameters = voicePiRelayPreviewParametersSchema.parse(
    rawInput.parameters,
  );
  const recordedAtMs = requireRecordedAtMilliseconds(recordedAt);
  const expiresAtMs = recordedAtMs + VOICE_PI_RELAY_PROOF_TTL_MS;
  const expiresAt = new Date(expiresAtMs).toISOString();
  database.exec("BEGIN IMMEDIATE");
  try {
    if (
      readRelay(database, parameters.commandId) !== undefined ||
      getPersistedCommand(database, parameters.commandId) !== undefined
    )
      throw authorityConflict(
        "The voice Pi relay command id is already in use.",
      );
    const snapshot = validateAuthority(database, parameters);
    const existing = readPreview(database, parameters.commandId);
    if (
      existing?.consumedAt !== undefined ||
      (existing !== undefined &&
        !samePreviewIntent(existing, parsed.actorId, parameters, snapshot))
    )
      throw authorityConflict(
        "The voice Pi relay command id is bound to different input.",
      );
    upsertPreview({
      actorId: parsed.actorId,
      database,
      expiresAt,
      expiresAtMs,
      parameters,
      proof: parsed.proof,
      recordedAt,
      snapshot,
    });
    const preview = requirePreview(database, parameters.commandId);
    database.exec("COMMIT");
    return previewResult(preview, parsed.proof);
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

const resultFromPersisted = (
  record: RelayRecord,
  persisted: PersistedCommandResult,
): VoicePiRelayResult =>
  voicePiRelayResultSchema.parse({
    commandId: record.commandId,
    contextRevision: record.contextRevision,
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: VOICE_PI_RELAY_METHOD,
    receipt: commandReceiptFromPersisted(record.commandId, persisted),
    releaseQualified: false,
    schemaVersion: VOICE_SCHEMA_VERSION,
    sessionId: record.sessionId,
    workspaceId: record.workspaceId,
    workspaceRevision: record.workspaceRevision,
  });

const acknowledgedResult = (
  database: DatabaseSync,
  record: RelayRecord,
  duplicate: boolean,
): VoicePiRelayResult => {
  const persisted = getPersistedCommand(database, record.commandId);
  if (persisted?.method !== VOICE_PI_RELAY_METHOD)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The acknowledged voice Pi relay receipt is missing.",
    );
  return resultFromPersisted(record, { ...persisted, duplicate });
};

const idempotentRelay = (
  database: DatabaseSync,
  input: PrepareVoicePiRelayInput,
): undefined | VoicePiRelayCommand => {
  const record = readRelay(database, input.parameters.commandId);
  if (record === undefined) {
    if (getPersistedCommand(database, input.parameters.commandId) !== undefined)
      throw authorityConflict(
        "The voice Pi relay command id is already in use.",
      );
    return undefined;
  }
  if (
    record.actorId !== input.actorId ||
    record.requestDigest !== input.requestDigest
  )
    throw authorityConflict(
      "The voice Pi relay command id is bound to different input.",
    );
  return record.phase === "acknowledged"
    ? {
        phase: "acknowledged",
        result: acknowledgedResult(database, record, true),
      }
    : { delivery: "duplicate", phase: record.phase };
};

const requireDispatchCapacity = (database: DatabaseSync): void => {
  const row = database
    .prepare(
      `SELECT count(*) AS value FROM voice_pi_relays
       WHERE phase = 'dispatching'`,
    )
    .get() as undefined | { readonly value?: bigint | number };
  if (row !== undefined && Number(row.value) < MAXIMUM_IN_FLIGHT_RELAYS) return;
  throw authorityConflict("The voice Pi relay dispatch capacity is exhausted.");
};

const requireMatchingPreview = (input: {
  readonly actorId: string;
  readonly parameters: VoicePiRelayParameters;
  readonly preview: PreviewRecord;
  readonly recordedAtMs: number;
}): void => {
  const { parameters, preview } = input;
  if (
    preview.consumedAt !== undefined ||
    preview.expiresAtMs <= input.recordedAtMs ||
    preview.actorId !== input.actorId ||
    preview.method !== VOICE_PI_RELAY_METHOD ||
    preview.bodyIntentDigest !== voicePiRelayBodyIntentDigest(parameters.body) ||
    preview.proofDigest !== proofDigest(parameters.proof) ||
    preview.workspaceId !== parameters.workspaceId ||
    preview.workspaceRevision !== parameters.expectedWorkspaceRevision ||
    preview.contextRevision !== parameters.expectedContextRevision ||
    preview.sessionId !== parameters.sessionId
  )
    throw authorityConflict(
      "The voice Pi relay preview proof is invalid or expired.",
    );
};

const insertPreparedRelay = (input: {
  readonly command: PrepareVoicePiRelayInput;
  readonly database: DatabaseSync;
  readonly preview: PreviewRecord;
  readonly recordedAt: string;
}): void => {
  input.database
    .prepare(
      `INSERT INTO voice_pi_relays(
        command_id, actor_id, request_digest, input_digest, workspace_id,
        workspace_revision, context_revision, session_id, pi_session_id,
        phase, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?, ?)`,
    )
    .run(
      input.command.parameters.commandId,
      input.command.actorId,
      input.command.requestDigest,
      voicePiRelayBodyIntentDigest(input.command.parameters.body),
      input.preview.workspaceId,
      BigInt(input.preview.workspaceRevision),
      BigInt(input.preview.contextRevision),
      input.preview.sessionId,
      input.preview.piSessionId,
      input.recordedAt,
      input.recordedAt,
    );
};

const consumePreview = (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
  recordedAtMs: number,
): void => {
  const changed = database
    .prepare(
      `UPDATE voice_pi_relay_previews
       SET consumed_at = ?, consumed_at_ms = ?, updated_at = ?
       WHERE command_id = ? AND consumed_at IS NULL AND expires_at_ms > ?`,
    )
    .run(recordedAt, recordedAtMs, recordedAt, commandId, recordedAtMs);
  if (changed.changes !== 1)
    throw authorityConflict(
      "The voice Pi relay preview proof is invalid or expired.",
    );
};

export const prepareVoicePiRelay = (
  database: DatabaseSync,
  rawInput: PrepareVoicePiRelayInput,
  recordedAt: string,
): VoicePiRelayCommand => {
  const command = decodePrepareInput(rawInput);
  const parameters = voicePiRelayParametersSchema.parse(rawInput.parameters);
  const input = { ...command, parameters };
  const replay = idempotentRelay(database, input);
  if (replay !== undefined) return replay;
  const recordedAtMs = requireRecordedAtMilliseconds(recordedAt);
  database.exec("BEGIN IMMEDIATE");
  try {
    const concurrent = idempotentRelay(database, input);
    if (concurrent !== undefined) {
      database.exec("COMMIT");
      return concurrent;
    }
    const preview = requirePreview(database, parameters.commandId);
    requireMatchingPreview({
      actorId: input.actorId,
      parameters,
      preview,
      recordedAtMs,
    });
    const authority = validateAuthority(database, parameters);
    if (
      authority.sessionId !== preview.sessionId ||
      authority.piSessionId !== preview.piSessionId ||
      authority.activationCommandId !== preview.activationCommandId
    )
      throw authorityConflict(
        "The Pi runtime Session changed after relay preview.",
      );
    insertPreparedRelay({ command: input, database, preview, recordedAt });
    consumePreview(database, parameters.commandId, recordedAt, recordedAtMs);
    database.exec("COMMIT");
    return { delivery: "new", phase: "prepared" };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

const transitionPhase = (input: {
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly expected: VoicePiRelayPhase;
  readonly next: VoicePiRelayPhase;
  readonly recordedAt: string;
}): void => {
  const changed = input.database
    .prepare(
      `UPDATE voice_pi_relays SET phase = ?, updated_at = ?
       WHERE command_id = ? AND phase = ?`,
    )
    .run(input.next, input.recordedAt, input.commandId, input.expected);
  if (changed.changes !== 1)
    throw authorityConflict("The voice Pi relay phase changed concurrently.");
};

export const claimPreparedVoicePiRelay = (
  database: DatabaseSync,
  rawParameters: VoicePiRelayParameters,
  recordedAt: string,
): VoicePiRelayClaim => {
  const parameters = voicePiRelayParametersSchema.parse(rawParameters);
  const record = requireRelay(database, parameters.commandId);
  if (record.phase !== "prepared")
    return {
      commandId: parameters.commandId,
      kind: "not-dispatchable",
      phase: record.phase,
    };
  const preview = requirePreview(database, parameters.commandId);
  const authority = validateAuthority(database, parameters);
  if (
    authority.sessionId !== record.sessionId ||
    authority.piSessionId !== record.piSessionId ||
    authority.activationCommandId !== preview.activationCommandId
  )
    throw authorityConflict(
      "The Pi runtime Session changed before relay dispatch.",
    );
  requireDispatchCapacity(database);
  transitionPhase({
    commandId: parameters.commandId,
    database,
    expected: "prepared",
    next: "dispatching",
    recordedAt,
  });
  return {
    commandId: parameters.commandId,
    kind: "claimed",
    piSessionId: record.piSessionId,
  };
};

const acknowledgedCommand = (record: RelayRecord): PersistedCommand => ({
  actorId: record.actorId,
  aggregateId: record.commandId,
  aggregateType: VOICE_PI_RELAY_AGGREGATE_TYPE,
  commandId: record.commandId,
  eventPayloadJson: JSON.stringify({
    contextRevision: record.contextRevision,
    inputDigest: record.inputDigest,
    sessionId: record.sessionId,
    workspaceId: record.workspaceId,
    workspaceRevision: record.workspaceRevision,
  }),
  eventType: "voice.pi.relay.acknowledged",
  expectedRevision: 0n,
  method: VOICE_PI_RELAY_METHOD,
  requestDigest: record.requestDigest,
  resultJson: JSON.stringify({ acknowledged: true }),
  targetId: record.sessionId,
  targetType: "session",
});

export const acknowledgeVoicePiRelay = (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
): VoicePiRelayCommand => {
  const record = readRelay(database, commandId);
  if (record?.phase !== "dispatching")
    throw authorityConflict(
      "The voice Pi relay is not awaiting acknowledgement.",
    );
  const persisted = commitCommandWithMutation({
    database,
    input: acknowledgedCommand(record),
    mutate: () => {
      transitionPhase({
        commandId,
        database,
        expected: "dispatching",
        next: "acknowledged",
        recordedAt,
      });
    },
    recordedAt,
  });
  return {
    phase: "acknowledged",
    result: resultFromPersisted(record, persisted),
  };
};

export const fenceVoicePiRelayOutcomeUnknown = (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
): VoicePiRelayCommand => {
  const record = readRelay(database, commandId);
  if (record === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The voice Pi relay was not found.",
    );
  if (record.phase === "acknowledged")
    return {
      phase: "acknowledged",
      result: acknowledgedResult(database, record, false),
    };
  if (record.phase !== "outcome-unknown")
    transitionPhase({
      commandId,
      database,
      expected: record.phase,
      next: "outcome-unknown",
      recordedAt,
    });
  return { delivery: "duplicate", phase: "outcome-unknown" };
};

export const readVoicePiRelay = (
  database: DatabaseSync,
  commandId: string,
): VoicePiRelayCommand => {
  const record = readRelay(database, commandId);
  if (record === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The voice Pi relay was not found.",
    );
  return record.phase === "acknowledged"
    ? {
        phase: "acknowledged",
        result: acknowledgedResult(database, record, true),
      }
    : { delivery: "duplicate", phase: record.phase };
};

export const reconcileVoicePiRelay = (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
): VoicePiRelayReconcileResult => {
  const preview = requirePreview(database, commandId);
  const relay = readRelay(database, commandId);
  if (
    (relay === undefined && preview.consumedAt !== undefined) ||
    (relay !== undefined && preview.consumedAt === undefined)
  )
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The voice Pi relay preview consumption state is invalid.",
    );
  const state =
    relay?.phase ??
    (preview.expiresAtMs <= requireRecordedAtMilliseconds(recordedAt)
      ? "expired"
      : "previewed");
  return voicePiRelayReconcileResultSchema.parse({
    commandId,
    contextRevision: preview.contextRevision,
    expiresAt: preview.expiresAt,
    method: "voice.pi.relay.reconcile",
    releaseQualified: false,
    schemaVersion: VOICE_SCHEMA_VERSION,
    sessionId: preview.sessionId,
    state,
    workspaceId: preview.workspaceId,
    workspaceRevision: preview.workspaceRevision,
  });
};

export const reconcileInFlightVoicePiRelays = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const rows = database
    .prepare(
      `SELECT command_id AS commandId FROM voice_pi_relays
       WHERE phase = 'dispatching'
       ORDER BY created_at, command_id LIMIT ?`,
    )
    .all(MAXIMUM_IN_FLIGHT_RELAYS + 1)
    .map((row) => decodeRelayIdentityRow(row));
  if (rows.length > MAXIMUM_IN_FLIGHT_RELAYS)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The recoverable voice Pi relay bound is invalid.",
    );
  rows.forEach((row) => {
    fenceVoicePiRelayOutcomeUnknown(database, row.commandId, recordedAt);
  });
  return rows.length;
};
