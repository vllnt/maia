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
} from "@maiaos/protocol/voice-pi-relay";
import { type Effect, Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  readWorkspaceContext,
  showActiveWorkspaceContext,
} from "../../project-workspace/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  readSession,
  requireSessionAdmission,
} from "../../session/storage/record/index.js";
import {
  sendAuthorizedTurn,
  turnSendRequestDigest,
} from "../../session/turn/storage/index.js";
import {
  commitCommandWithMutation,
  getPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";

const voicePiRelayBodyIntentDigest = (body: string): string =>
  createHash("sha256").update(body).digest("hex");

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
const MAXIMUM_PENDING_VOICE_PI_RELAY_PREVIEWS = 1024;
const privateIdentifierSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);
const digestSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const proofSchema = Schema.String.check(
  Schema.isBetweenLength(43, 43),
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
  workspaceRevision: string,
) => {
  const rows = database
    .prepare(
      `SELECT activation.command_id AS activationCommandId,
        activation.runtime_session_id AS piSessionId,
        sessions.session_id AS sessionId
       FROM sessions
       JOIN session_runtime_activations AS activation
         ON activation.session_id = sessions.session_id
       WHERE sessions.workspace_id = ? AND sessions.workspace_revision = ?
         AND sessions.runtime = 'pi' AND sessions.profile = 'pi-rpc'
         AND sessions.state = 'running'
         AND activation.runtime = 'pi' AND activation.profile = 'pi-rpc'
         AND activation.status = 'ready'
         AND activation.runtime_session_id IS NOT NULL
       ORDER BY sessions.sequence LIMIT 2`,
    )
    .all(workspaceId, BigInt(workspaceRevision))
    .map((row) => decodeEligiblePiSession(row));
  return rows.length === 1 ? rows[0] : undefined;
};

const validateAuthority = (
  database: DatabaseSync,
  parameters: VoicePiRelayPreviewParameters,
): RelaySnapshot => {
  const current = requireWorkspaceAuthority(database, parameters);
  const session = readOnlyEligiblePiSession(
    database,
    parameters.workspaceId,
    current.workspace.revision,
  );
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

const samePreviewIntent = (input: {
  readonly actorId: string;
  readonly parameters: VoicePiRelayPreviewParameters;
  readonly preview: PreviewRecord;
  readonly snapshot: RelaySnapshot;
}): boolean => {
  const { actorId, parameters, preview, snapshot } = input;
  return (
    preview.actorId === actorId &&
    preview.method === VOICE_PI_RELAY_METHOD &&
    preview.bodyIntentDigest ===
      voicePiRelayBodyIntentDigest(parameters.body) &&
    preview.workspaceId === parameters.workspaceId &&
    preview.workspaceRevision === parameters.expectedWorkspaceRevision &&
    preview.contextRevision === parameters.expectedContextRevision &&
    preview.sessionId === snapshot.sessionId &&
    preview.piSessionId === snapshot.piSessionId &&
    preview.activationCommandId === snapshot.activationCommandId
  );
};

const UPSERT_PREVIEW_SQL = `INSERT INTO voice_pi_relay_previews(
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
  updated_at = excluded.updated_at`;

const previewInsertValues = (input: {
  readonly actorId: string;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly parameters: VoicePiRelayPreviewParameters;
  readonly proof: string;
  readonly recordedAt: string;
  readonly snapshot: RelaySnapshot;
}) =>
  [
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
  ] as const;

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
  const { database, ...values } = input;
  database.prepare(UPSERT_PREVIEW_SQL).run(...previewInsertValues(values));
};

const requireUnusedPreviewCommand = (
  database: DatabaseSync,
  commandId: string,
): void => {
  if (
    readRelay(database, commandId) !== undefined ||
    getPersistedCommand(database, commandId) !== undefined
  )
    throw authorityConflict("The voice Pi relay command id is already in use.");
};

const requireReplaceablePreview = (input: {
  readonly actorId: string;
  readonly existing?: PreviewRecord;
  readonly parameters: VoicePiRelayPreviewParameters;
  readonly snapshot: RelaySnapshot;
}): void => {
  const { actorId, existing, parameters, snapshot } = input;
  if (
    existing?.consumedAt !== undefined ||
    (existing !== undefined &&
      !samePreviewIntent({ actorId, parameters, preview: existing, snapshot }))
  )
    throw authorityConflict(
      "The voice Pi relay command id is bound to different input.",
    );
};

const pendingPreviewCount = (database: DatabaseSync): number => {
  const row = database
    .prepare(
      `SELECT count(*) AS value FROM voice_pi_relay_previews
       WHERE consumed_at_ms IS NULL`,
    )
    .get() as undefined | { readonly value?: bigint | number };
  const value = row?.value;
  const count = typeof value === "bigint" ? Number(value) : value;
  if (count === undefined || !Number.isSafeInteger(count) || count < 0)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The pending voice Pi relay preview count is invalid.",
    );
  return count;
};

const evictOldestExpiredPreview = (
  database: DatabaseSync,
  recordedAtMs: number,
): void => {
  database
    .prepare(
      `DELETE FROM voice_pi_relay_previews
       WHERE command_id = (
         SELECT preview.command_id
         FROM voice_pi_relay_previews AS preview
         WHERE preview.consumed_at_ms IS NULL
           AND preview.expires_at_ms <= ?
           AND NOT EXISTS (
             SELECT 1 FROM voice_pi_relays AS relay
             WHERE relay.command_id = preview.command_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM command_receipts AS receipt
             WHERE receipt.command_id = preview.command_id
           )
         ORDER BY preview.expires_at_ms, preview.created_at,
           preview.command_id
         LIMIT 1
       )`,
    )
    .run(recordedAtMs);
};

const requirePendingPreviewCapacity = (
  database: DatabaseSync,
  recordedAtMs: number,
): void => {
  if (pendingPreviewCount(database) < MAXIMUM_PENDING_VOICE_PI_RELAY_PREVIEWS)
    return;
  evictOldestExpiredPreview(database, recordedAtMs);
  if (pendingPreviewCount(database) < MAXIMUM_PENDING_VOICE_PI_RELAY_PREVIEWS)
    return;
  throw makeNodeRuntimeError(
    "saturated",
    "The pending voice Pi relay preview capacity is exhausted.",
    true,
  );
};

const persistPreview = (input: {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly parameters: VoicePiRelayPreviewParameters;
  readonly proof: string;
  readonly recordedAt: string;
}): VoicePiRelayPreviewResult => {
  const { actorId, database, parameters, proof, recordedAt } = input;
  const recordedAtMs = requireRecordedAtMilliseconds(recordedAt);
  const expiresAtMs = recordedAtMs + VOICE_PI_RELAY_PROOF_TTL_MS;
  const expiresAt = new Date(expiresAtMs).toISOString();
  return inImmediateTransaction(database, () => {
    requireUnusedPreviewCommand(database, parameters.commandId);
    const snapshot = validateAuthority(database, parameters);
    const existing = readPreview(database, parameters.commandId);
    requireReplaceablePreview({ actorId, existing, parameters, snapshot });
    if (existing === undefined)
      requirePendingPreviewCapacity(database, recordedAtMs);
    upsertPreview({ ...input, expiresAt, expiresAtMs, snapshot });
    return previewResult(requirePreview(database, parameters.commandId), proof);
  });
};

const MANAGED_PREVIEW_PREFIX = "managed_voice_";

const requireExternalRelayCommand = (commandId: string): void => {
  if (commandId.startsWith(MANAGED_PREVIEW_PREFIX))
    throw authorityConflict(
      "Managed voice previews cannot dispatch an external Pi relay.",
    );
};

type ManagedVoicePreviewInput = {
  readonly actorId: string;
  readonly commandId: string;
  readonly expectedSessionRevision: string;
  readonly projectId: string;
  readonly proof: string;
  readonly sessionId: string;
  readonly utterance: string;
  readonly voice: {
    readonly actorId: string;
    readonly contextRevision: string;
    readonly expiresAt: string;
    readonly id: string;
    readonly workspaceId: string;
    readonly workspaceRevision: string;
  };
};

const managedPreviewParameters = (
  input: ManagedVoicePreviewInput,
  recordedAt: string,
) => {
  const parsed = decodePreviewInput(input);
  const now = requireRecordedAtMilliseconds(recordedAt);
  const voiceExpiry = requireRecordedAtMilliseconds(input.voice.expiresAt);
  [input.commandId, input.sessionId, input.projectId, input.voice.id].forEach(
    (identifier) => {
      Schema.decodeUnknownSync(privateIdentifierSchema)(identifier);
    },
  );
  if (
    !/^[1-9][0-9]*$/u.test(input.expectedSessionRevision) ||
    !input.commandId.startsWith(MANAGED_PREVIEW_PREFIX) ||
    parsed.actorId !== input.voice.actorId ||
    voiceExpiry <= now
  )
    throw authorityConflict(
      "The managed voice authority is invalid or expired.",
    );
  const turnInput = input.utterance.trim();
  return voicePiRelayPreviewParametersSchema.parse({
    body: turnInput,
    commandId: input.commandId,
    expectedContextRevision: input.voice.contextRevision,
    expectedWorkspaceRevision: input.voice.workspaceRevision,
    workspaceId: input.voice.workspaceId,
  });
};

const MANAGED_SESSION_SQL = `SELECT activation.command_id AS activationCommandId,
      activation.runtime_session_id AS piSessionId, sessions.session_id AS sessionId
      FROM sessions JOIN session_runtime_activations AS activation
        ON activation.session_id = sessions.session_id
      WHERE sessions.session_id = ? AND sessions.revision = ?
        AND sessions.workspace_id = ? AND sessions.workspace_revision = ?
        AND sessions.runtime = 'pi' AND sessions.profile = 'pi-rpc'
        AND sessions.state = 'running' AND activation.runtime = 'pi'
        AND activation.profile = 'pi-rpc' AND activation.status = 'ready'
        AND activation.runtime_session_id IS NOT NULL`;

const managedSessionSnapshot = (
  database: DatabaseSync,
  input: ManagedVoicePreviewInput,
): RelaySnapshot => {
  const row = database
    .prepare(MANAGED_SESSION_SQL)
    .get(
      input.sessionId,
      BigInt(input.expectedSessionRevision),
      input.voice.workspaceId,
      BigInt(input.voice.workspaceRevision),
    );
  if (row === undefined)
    throw authorityConflict(
      "The exact managed Session is not running at the accepted revision.",
    );
  const session = decodeEligiblePiSession(row);
  return {
    ...session,
    contextRevision: input.voice.contextRevision,
    workspaceId: input.voice.workspaceId,
    workspaceRevision: input.voice.workspaceRevision,
  };
};

const managedBoundParameters = (
  database: DatabaseSync,
  input: ManagedVoicePreviewInput,
  parameters: VoicePiRelayPreviewParameters,
) => {
  const current = requireWorkspaceAuthority(database, parameters);
  if (current.context.systemPromptInput.focus.projectId !== input.projectId)
    throw authorityConflict(
      "The managed voice Project is not the active focus.",
    );
  return {
    ...parameters,
    body: JSON.stringify([
      "managed-voice-turn/v1",
      input.actorId,
      input.voice.id,
      input.voice.expiresAt,
      input.sessionId,
      input.expectedSessionRevision,
      input.projectId,
      current.context.systemPromptInput,
      parameters.body,
    ]),
  };
};

const managedPreviewExpiry = (recordedAt: string, voiceExpiresAt: string) => {
  const now = requireRecordedAtMilliseconds(recordedAt);
  const expiresAtMs = Math.min(
    now + VOICE_PI_RELAY_PROOF_TTL_MS,
    requireRecordedAtMilliseconds(voiceExpiresAt),
  );
  return { expiresAt: new Date(expiresAtMs).toISOString(), expiresAtMs, now };
};

type ManagedPreviewValues = {
  readonly database: DatabaseSync;
  readonly input: ManagedVoicePreviewInput;
  readonly parameters: VoicePiRelayPreviewParameters;
  readonly recordedAt: string;
  readonly snapshot: RelaySnapshot;
};

const persistManagedPreview = (values: ManagedPreviewValues) => {
  const { database, input, parameters, recordedAt, snapshot } = values;
  const { expiresAt, expiresAtMs, now } = managedPreviewExpiry(
    recordedAt,
    input.voice.expiresAt,
  );
  requireUnusedPreviewCommand(database, input.commandId);
  const existing = readPreview(database, input.commandId);
  requireReplaceablePreview({
    actorId: input.actorId,
    existing,
    parameters,
    snapshot,
  });
  if (existing === undefined) requirePendingPreviewCapacity(database, now);
  upsertPreview({
    ...values,
    actorId: input.actorId,
    expiresAt,
    expiresAtMs,
    proof: input.proof,
  });
  storeManagedMetadata(database, input, boundDigest(parameters));
  return expiresAt;
};

const storeManagedMetadata = (
  database: DatabaseSync,
  input: ManagedVoicePreviewInput,
  digest: string,
) => {
  database
    .prepare(
      `UPDATE voice_pi_relay_previews
    SET managed_metadata_json = ? WHERE command_id = ?`,
    )
    .run(JSON.stringify(managedMetadata(input, digest)), input.commandId);
};

const boundDigest = (parameters: VoicePiRelayPreviewParameters) =>
  voicePiRelayBodyIntentDigest(parameters.body);

const managedTurnParameters = (input: ManagedVoicePreviewInput) => ({
  commandId: input.commandId,
  expectedRevision: input.expectedSessionRevision,
  input: { text: input.utterance.trim(), type: "text" as const },
  sessionId: input.sessionId,
});

const managedMetadata = (
  input: ManagedVoicePreviewInput,
  inputDigest: string,
) => ({
  action: "turn.send",
  actorId: input.actorId,
  authorityDigest: voicePiRelayBodyIntentDigest(
    JSON.stringify([
      input.actorId,
      input.commandId,
      input.expectedSessionRevision,
      input.projectId,
      input.sessionId,
      input.utterance.trim(),
      input.voice.actorId,
      input.voice.contextRevision,
      input.voice.expiresAt,
      input.voice.id,
      input.voice.workspaceId,
      input.voice.workspaceRevision,
    ]),
  ),
  expectedRevision: input.expectedSessionRevision,
  inputDigest,
  requestDigest: turnSendRequestDigest(managedTurnParameters(input)),
  sessionId: input.sessionId,
  version: 1,
});

const managedPreviewResult = (
  input: ManagedVoicePreviewInput,
  parameters: VoicePiRelayPreviewParameters,
  expiry: { readonly expiresAt: string; readonly snapshot: RelaySnapshot },
) => ({
  commandId: input.commandId,
  contextRevision: expiry.snapshot.contextRevision,
  expectedSessionRevision: input.expectedSessionRevision,
  expiresAt: expiry.expiresAt,
  inputDigest: voicePiRelayBodyIntentDigest(parameters.body),
  kind: "confirmation-required" as const,
  projectId: input.projectId,
  proof: input.proof,
  sessionId: input.sessionId,
  target: "pi-managed" as const,
  turnInput: input.utterance.trim(),
  turnSendSupported: false as const,
  voiceSessionId: input.voice.id,
  workspaceId: expiry.snapshot.workspaceId,
  workspaceRevision: expiry.snapshot.workspaceRevision,
});

/** Internal storage boundary: voice authority must come from Node, never a request. */
export const previewManagedVoiceTurn = (
  database: DatabaseSync,
  input: ManagedVoicePreviewInput,
  recordedAt: string,
) => {
  const parameters = managedPreviewParameters(input, recordedAt);
  return inImmediateTransaction(database, () => {
    const bound = managedBoundParameters(database, input, parameters);
    const snapshot = managedSessionSnapshot(database, input);
    const expiresAt = persistManagedPreview({
      database,
      input,
      parameters: bound,
      recordedAt,
      snapshot,
    });
    return managedPreviewResult(input, bound, { expiresAt, snapshot });
  });
};

type ManagedVoiceDispatchInput = ManagedVoicePreviewInput & {
  readonly confirmation: {
    readonly action: "turn.send";
    readonly commandId: string;
    readonly inputDigest: string;
    readonly proof: string;
    readonly sessionId: string;
  };
};

const requireManagedConfirmation = (
  database: DatabaseSync,
  input: ManagedVoiceDispatchInput,
) => {
  const preview = requirePreview(database, input.commandId);
  const confirmation = input.confirmation;
  if (
    confirmation.action !== "turn.send" ||
    confirmation.commandId !== input.commandId ||
    confirmation.sessionId !== input.sessionId ||
    confirmation.inputDigest !== preview.bodyIntentDigest ||
    proofDigest(confirmation.proof) !== preview.proofDigest ||
    confirmation.proof !== input.proof ||
    preview.actorId !== input.actorId
  )
    throw authorityConflict(
      "The managed voice confirmation does not match the preview.",
    );
  const row = readManagedMetadata(database, input.commandId);
  if (
    row.metadata !==
    JSON.stringify(managedMetadata(input, preview.bodyIntentDigest))
  )
    throw authorityConflict(
      "The managed voice preview metadata does not match.",
    );
  return { preview, row };
};

const readManagedMetadata = (database: DatabaseSync, commandId: string) =>
  database
    .prepare(
      `SELECT managed_metadata_json AS metadata,
    managed_confirmation_digest AS confirmation, managed_receipt_json AS receipt
    FROM voice_pi_relay_previews WHERE command_id = ?`,
    )
    .get(commandId) as {
    confirmation: null | string;
    metadata: null | string;
    receipt: null | string;
  };

const consumeManagedConfirmation = (
  context: {
    database: DatabaseSync;
    input: ManagedVoiceDispatchInput;
    recordedAt: string;
  },
  command: PersistedCommand,
) => {
  const { database, input, recordedAt } = context;
  const { preview } = requireManagedConfirmation(database, input);
  const parameters = managedPreviewParameters(input, recordedAt);
  const bound = managedBoundParameters(database, input, parameters);
  if (boundDigest(bound) !== preview.bodyIntentDigest)
    throw authorityConflict("The managed voice context changed after preview.");
  requireSameRuntime(
    managedSessionSnapshot(database, input),
    preview,
    "The managed Pi runtime changed after preview.",
  );
  consumePreview({
    commandId: input.commandId,
    database,
    recordedAt,
    recordedAtMs: requireRecordedAtMilliseconds(recordedAt),
  });
  storeManagedReceipt(database, input, command);
};

const storeManagedReceipt = (
  database: DatabaseSync,
  input: ManagedVoiceDispatchInput,
  command: PersistedCommand,
) => {
  database
    .prepare(
      `UPDATE voice_pi_relay_previews
    SET managed_confirmation_digest = ?, managed_receipt_json = ?
    WHERE command_id = ?`,
    )
    .run(
      proofDigest(input.confirmation.proof),
      command.resultJson,
      input.commandId,
    );
};

const recoverManagedConfirmation = (
  database: DatabaseSync,
  input: ManagedVoiceDispatchInput,
) => {
  const { preview, row } = requireManagedConfirmation(database, input);
  const receipt = getPersistedCommand(database, input.commandId);
  if (
    preview.consumedAt === undefined ||
    row.confirmation !== preview.proofDigest ||
    receipt?.method !== "turn.send" ||
    receipt.actorId !== input.actorId ||
    row.receipt !== receipt.resultJson
  )
    throw authorityConflict(
      "The managed voice consumed receipt does not match.",
    );
};

/** Internal: returns the ordinary queued turn, never prompts a worker. */
export const dispatchManagedVoiceTurn = (
  database: DatabaseSync,
  input: ManagedVoiceDispatchInput,
  recordedAt: string,
) => {
  const parameters = managedTurnParameters(input);
  return sendAuthorizedTurn(
    database,
    {
      actorId: input.actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    {
      consume: (command) => {
        consumeManagedConfirmation({ database, input, recordedAt }, command);
      },
      recordedAt,
      recover: () => {
        recoverManagedConfirmation(database, input);
      },
    },
  );
};

export const previewVoicePiRelay = (
  database: DatabaseSync,
  rawInput: PreviewVoicePiRelayInput,
  recordedAt: string,
): VoicePiRelayPreviewResult => {
  const parsed = decodePreviewInput(rawInput);
  requireExternalRelayCommand(rawInput.parameters.commandId);
  return persistPreview({
    actorId: parsed.actorId,
    database,
    parameters: voicePiRelayPreviewParametersSchema.parse(rawInput.parameters),
    proof: parsed.proof,
    recordedAt,
  });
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
  const { actorId, parameters, preview, recordedAtMs } = input;
  if (
    preview.consumedAt !== undefined ||
    preview.expiresAtMs <= recordedAtMs ||
    preview.actorId !== actorId ||
    preview.method !== VOICE_PI_RELAY_METHOD ||
    preview.bodyIntentDigest !==
      voicePiRelayBodyIntentDigest(parameters.body) ||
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

const consumePreview = (input: {
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly recordedAtMs: number;
}): void => {
  const { commandId, database, recordedAt, recordedAtMs } = input;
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

const requireSameRuntime = (
  authority: RelaySnapshot,
  expected: Pick<
    PreviewRecord,
    "activationCommandId" | "piSessionId" | "sessionId"
  >,
  message: string,
): void => {
  if (
    authority.sessionId !== expected.sessionId ||
    authority.piSessionId !== expected.piSessionId ||
    authority.activationCommandId !== expected.activationCommandId
  )
    throw authorityConflict(message);
};

const prepareNewVoicePiRelay = (input: {
  readonly command: PrepareVoicePiRelayInput;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
}): VoicePiRelayCommand => {
  const { command, database, recordedAt } = input;
  const { actorId, parameters } = command;
  return inImmediateTransaction(database, () => {
    const concurrent = idempotentRelay(database, command);
    if (concurrent !== undefined) return concurrent;
    const recordedAtMs = requireRecordedAtMilliseconds(recordedAt);
    const preview = requirePreview(database, parameters.commandId);
    requireMatchingPreview({ actorId, parameters, preview, recordedAtMs });
    requireSameRuntime(
      validateAuthority(database, parameters),
      preview,
      "The Pi runtime Session changed after relay preview.",
    );
    requireSessionAdmission(database, readSession(database, preview.sessionId));
    insertPreparedRelay({ command, database, preview, recordedAt });
    consumePreview({
      commandId: parameters.commandId,
      database,
      recordedAt,
      recordedAtMs,
    });
    return { delivery: "new", phase: "prepared" };
  });
};

export const prepareVoicePiRelay = (
  database: DatabaseSync,
  rawInput: PrepareVoicePiRelayInput,
  recordedAt: string,
): VoicePiRelayCommand => {
  requireExternalRelayCommand(rawInput.parameters.commandId);
  const input = {
    ...decodePrepareInput(rawInput),
    parameters: voicePiRelayParametersSchema.parse(rawInput.parameters),
  };
  return (
    idempotentRelay(database, input) ??
    prepareNewVoicePiRelay({ command: input, database, recordedAt })
  );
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

const requireClaimRuntime = (input: {
  readonly database: DatabaseSync;
  readonly parameters: VoicePiRelayParameters;
  readonly record: RelayRecord;
  readonly recordedAt: string;
}): void => {
  const { database, parameters, record, recordedAt } = input;
  const preview = requirePreview(database, parameters.commandId);
  if (
    preview.consumedAt === undefined ||
    preview.expiresAtMs <= requireRecordedAtMilliseconds(recordedAt)
  )
    throw authorityConflict(
      "The confirmed voice Pi relay authority expired before dispatch.",
    );
  requireSameRuntime(
    validateAuthority(database, parameters),
    {
      activationCommandId: preview.activationCommandId,
      piSessionId: record.piSessionId,
      sessionId: record.sessionId,
    },
    "The Pi runtime Session changed before relay dispatch.",
  );
  requireSessionAdmission(database, readSession(database, record.sessionId));
};

const claimRelayRecord = (input: {
  readonly database: DatabaseSync;
  readonly parameters: VoicePiRelayParameters;
  readonly record: RelayRecord;
  readonly recordedAt: string;
}): VoicePiRelayClaim => {
  const { database, parameters, record, recordedAt } = input;
  requireClaimRuntime({ database, parameters, record, recordedAt });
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

export const claimPreparedVoicePiRelay = (
  database: DatabaseSync,
  rawParameters: VoicePiRelayParameters,
  recordedAt: string,
): VoicePiRelayClaim => {
  const parameters = voicePiRelayParametersSchema.parse(rawParameters);
  return inImmediateTransaction(database, () => {
    const record = requireRelay(database, parameters.commandId);
    return record.phase === "prepared"
      ? claimRelayRecord({ database, parameters, record, recordedAt })
      : {
          commandId: parameters.commandId,
          kind: "not-dispatchable",
          phase: record.phase,
        };
  });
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

const reconciledRelayState = (
  preview: PreviewRecord,
  relay: RelayRecord | undefined,
  recordedAt: string,
): VoicePiRelayReconcileResult["state"] => {
  if (
    (relay === undefined && preview.consumedAt !== undefined) ||
    (relay !== undefined && preview.consumedAt === undefined)
  )
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The voice Pi relay preview consumption state is invalid.",
    );
  const expired =
    preview.expiresAtMs <= requireRecordedAtMilliseconds(recordedAt);
  if (relay?.phase === "prepared" && expired) return "expired";
  return relay?.phase ?? (expired ? "expired" : "previewed");
};

export const reconcileVoicePiRelay = (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
): VoicePiRelayReconcileResult => {
  const preview = requirePreview(database, commandId);
  return voicePiRelayReconcileResultSchema.parse({
    commandId,
    contextRevision: preview.contextRevision,
    expiresAt: preview.expiresAt,
    method: "voice.pi.relay.reconcile",
    releaseQualified: false,
    schemaVersion: VOICE_SCHEMA_VERSION,
    sessionId: preview.sessionId,
    state: reconciledRelayState(
      preview,
      readRelay(database, commandId),
      recordedAt,
    ),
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

/** The database operations the voice Pi relay adds to the Node database. */
export type VoicePiRelayDatabaseOperations = {
  readonly acknowledgeVoicePiRelay: (
    commandId: string,
  ) => Effect.Effect<VoicePiRelayCommand, NodeRuntimeError>;
  readonly claimPreparedVoicePiRelay: (
    parameters: VoicePiRelayParameters,
  ) => Effect.Effect<VoicePiRelayClaim, NodeRuntimeError>;
  readonly dispatchManagedVoiceTurn: (
    input: Parameters<typeof dispatchManagedVoiceTurn>[1],
  ) => Effect.Effect<
    ReturnType<typeof dispatchManagedVoiceTurn>,
    NodeRuntimeError
  >;
  readonly fenceVoicePiRelayOutcomeUnknown: (
    commandId: string,
  ) => Effect.Effect<VoicePiRelayCommand, NodeRuntimeError>;
  readonly prepareVoicePiRelay: (
    input: Parameters<typeof prepareVoicePiRelay>[1],
  ) => Effect.Effect<VoicePiRelayCommand, NodeRuntimeError>;
  readonly previewManagedVoiceTurn: (
    input: Parameters<typeof previewManagedVoiceTurn>[1],
  ) => Effect.Effect<
    ReturnType<typeof previewManagedVoiceTurn>,
    NodeRuntimeError
  >;
  readonly previewVoicePiRelay: (
    input: Parameters<typeof previewVoicePiRelay>[1],
  ) => Effect.Effect<VoicePiRelayPreviewResult, NodeRuntimeError>;
  readonly readVoicePiRelay: (
    commandId: string,
  ) => Effect.Effect<VoicePiRelayCommand, NodeRuntimeError>;
  readonly reconcileInFlightVoicePiRelays: () => Effect.Effect<
    number,
    NodeRuntimeError
  >;
  readonly reconcileVoicePiRelay: (
    commandId: string,
  ) => Effect.Effect<VoicePiRelayReconcileResult, NodeRuntimeError>;
};
