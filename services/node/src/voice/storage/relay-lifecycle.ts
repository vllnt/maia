import {
  VOICE_SCHEMA_VERSION,
  type VoicePiRelayReconcileResult,
  voicePiRelayReconcileResultSchema,
} from "@maiaos/protocol/voice-pi-relay";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  type PersistedCommand,
} from "../../storage/journal/index.js";

import {
  acknowledgedResult,
  readRelay,
  requirePreview,
  requireRecordedAtMilliseconds,
  resultFromPersisted,
  transitionPhase,
} from "./relay-access.js";
import {
  decodeRelayIdentityRow,
  type PreviewRecord,
  type RelayRecord,
  VOICE_PI_RELAY_AGGREGATE_TYPE,
  VOICE_PI_RELAY_METHOD,
  type VoicePiRelayCommand,
} from "./relay-shapes.js";
import {
  authorityConflict,
  MAXIMUM_IN_FLIGHT_RELAYS,
  type RelayDatabase,
} from "./storage.js";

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
  database: RelayDatabase,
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
  database: RelayDatabase,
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
  database: RelayDatabase,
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
  database: RelayDatabase,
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
  database: RelayDatabase,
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
