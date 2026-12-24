import { createHash } from "node:crypto";

import {
  VOICE_SCHEMA_VERSION,
  type VoicePiRelayPreviewParameters,
  type VoicePiRelayResult,
  voicePiRelayResultSchema,
} from "@maiaos/protocol/voice-pi-relay";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  readWorkspaceContext,
  showActiveWorkspaceContext,
} from "../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  getPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import {
  decodeEligiblePiSession,
  decodePreviewRecord,
  decodeRelayRecord,
  type PreviewRecord,
  type RelayRecord,
  type RelaySnapshot,
  VOICE_PI_RELAY_METHOD,
  type VoicePiRelayPhase,
} from "./relay-shapes.js";
import {
  authorityConflict,
  type RelayDatabase,
  statementWithBigInts,
} from "./storage.js";

export const proofDigest = (proof: string): string =>
  createHash("sha256").update(proof).digest("hex");

export const voicePiRelayBodyIntentDigest = (body: string): string =>
  createHash("sha256").update(body).digest("hex");

export const requireRecordedAtMilliseconds = (recordedAt: string): number => {
  const value = Date.parse(recordedAt);
  if (!Number.isSafeInteger(value))
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The voice Pi relay clock is invalid.",
    );
  return value;
};

export const requireWorkspaceAuthority = (
  database: RelayDatabase,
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
  database: RelayDatabase,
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

export const validateAuthority = (
  database: RelayDatabase,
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

export const readRelay = (
  database: RelayDatabase,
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

export const readPreview = (
  database: RelayDatabase,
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

export const requireRelay = (
  database: RelayDatabase,
  commandId: string,
): RelayRecord => {
  const record = readRelay(database, commandId);
  if (record !== undefined) return record;
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The voice Pi relay was not found.",
  );
};

export const requirePreview = (
  database: RelayDatabase,
  commandId: string,
): PreviewRecord => {
  const preview = readPreview(database, commandId);
  if (preview !== undefined) return preview;
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The voice Pi relay preview was not found.",
  );
};

export const resultFromPersisted = (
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

export const acknowledgedResult = (
  database: RelayDatabase,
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

export const transitionPhase = (input: {
  readonly commandId: string;
  readonly database: RelayDatabase;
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

export const MANAGED_PREVIEW_PREFIX = "managed_voice_";

export const requireExternalRelayCommand = (commandId: string): void => {
  if (commandId.startsWith(MANAGED_PREVIEW_PREFIX))
    throw authorityConflict(
      "Managed voice previews cannot dispatch an external Pi relay.",
    );
};
