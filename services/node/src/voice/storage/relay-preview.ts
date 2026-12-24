import {
  VOICE_PI_RELAY_PROOF_TTL_MS,
  VOICE_SCHEMA_VERSION,
  type VoicePiRelayPreviewParameters,
  voicePiRelayPreviewParametersSchema,
  type VoicePiRelayPreviewResult,
  voicePiRelayPreviewResultSchema,
} from "@maiaos/protocol/voice-pi-relay";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { getPersistedCommand } from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";

import {
  proofDigest,
  readPreview,
  readRelay,
  requireExternalRelayCommand,
  requirePreview,
  requireRecordedAtMilliseconds,
  validateAuthority,
  voicePiRelayBodyIntentDigest,
} from "./relay-access.js";
import {
  decodePreviewInput,
  MAXIMUM_PENDING_VOICE_PI_RELAY_PREVIEWS,
  type PreviewRecord,
  type PreviewVoicePiRelayInput,
  type RelaySnapshot,
  VOICE_PI_RELAY_METHOD,
} from "./relay-shapes.js";
import {
  authorityConflict,
  pendingPreviewCount,
  type RelayDatabase,
} from "./storage.js";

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

export const upsertPreview = (input: {
  readonly actorId: string;
  readonly database: RelayDatabase;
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

export const requireUnusedPreviewCommand = (
  database: RelayDatabase,
  commandId: string,
): void => {
  if (
    readRelay(database, commandId) !== undefined ||
    getPersistedCommand(database, commandId) !== undefined
  )
    throw authorityConflict("The voice Pi relay command id is already in use.");
};

export const requireReplaceablePreview = (input: {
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

const evictOldestExpiredPreview = (
  database: RelayDatabase,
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

export const requirePendingPreviewCapacity = (
  database: RelayDatabase,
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
  readonly database: RelayDatabase;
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

export const previewVoicePiRelay = (
  database: RelayDatabase,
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

export const consumePreview = (input: {
  readonly commandId: string;
  readonly database: RelayDatabase;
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

export const requireSameRuntime = (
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
