import {
  VOICE_PI_RELAY_PROOF_TTL_MS,
  type VoicePiRelayPreviewParameters,
  voicePiRelayPreviewParametersSchema,
} from "@maiaos/protocol/voice-pi-relay";
import { Schema } from "effect";

import { turnSendRequestDigest } from "../../session/turn/storage/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";

import {
  MANAGED_PREVIEW_PREFIX,
  readPreview,
  requireRecordedAtMilliseconds,
  requireWorkspaceAuthority,
  voicePiRelayBodyIntentDigest,
} from "./relay-access.js";
import {
  requirePendingPreviewCapacity,
  requireReplaceablePreview,
  requireUnusedPreviewCommand,
  upsertPreview,
} from "./relay-preview.js";
import {
  decodeEligiblePiSession,
  decodePreviewInput,
  privateIdentifierSchema,
  type RelaySnapshot,
} from "./relay-shapes.js";
import { authorityConflict, type RelayDatabase } from "./storage.js";

export type ManagedVoicePreviewInput = {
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

export const managedPreviewParameters = (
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

export const managedSessionSnapshot = (
  database: RelayDatabase,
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

export const managedBoundParameters = (
  database: RelayDatabase,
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
  readonly database: RelayDatabase;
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
  database: RelayDatabase,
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

export const boundDigest = (parameters: VoicePiRelayPreviewParameters) =>
  voicePiRelayBodyIntentDigest(parameters.body);

export const managedTurnParameters = (input: ManagedVoicePreviewInput) => ({
  commandId: input.commandId,
  expectedRevision: input.expectedSessionRevision,
  input: { text: input.utterance.trim(), type: "text" as const },
  sessionId: input.sessionId,
});

export const managedMetadata = (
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
  database: RelayDatabase,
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
