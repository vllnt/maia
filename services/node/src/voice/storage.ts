import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  VOICE_SCHEMA_VERSION,
  type VoicePiRelayParameters,
  voicePiRelayParametersSchema,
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

type PrepareVoicePiRelayInput = {
  readonly actorId: string;
  readonly parameters: VoicePiRelayParameters;
  readonly requestDigest: string;
};

type RelaySnapshot = {
  readonly contextRevision: string;
  readonly piSessionId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly workspaceRevision: string;
};

type RelayRecord = RelaySnapshot & {
  readonly actorId: string;
  readonly commandId: string;
  readonly inputDigest: string;
  readonly phase: VoicePiRelayPhase;
  readonly requestDigest: string;
};

const MAXIMUM_IN_FLIGHT_RELAYS = 1024;
const privateIdentifierSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);
const digestSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const prepareInputSchema = Schema.Struct({
  actorId: privateIdentifierSchema,
  requestDigest: digestSchema,
});
const decodePrepareInput = Schema.decodeUnknownSync(prepareInputSchema);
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
const relayIdentityRowSchema = Schema.Struct({ commandId: Schema.String });
const eligiblePiSessionSchema = Schema.Struct({
  piSessionId: Schema.String,
  sessionId: Schema.String,
});
const decodeEligiblePiSession = Schema.decodeUnknownSync(
  eligiblePiSessionSchema,
);
const decodeRelayRecord = Schema.decodeUnknownSync(relayRecordSchema);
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

const requireWorkspaceAuthority = (
  database: DatabaseSync,
  parameters: VoicePiRelayParameters,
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
      `SELECT sessions.session_id AS sessionId,
        activation.runtime_session_id AS piSessionId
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
  parameters: VoicePiRelayParameters,
): RelaySnapshot => {
  const current = requireWorkspaceAuthority(database, parameters);
  const session = readOnlyEligiblePiSession(database, parameters.workspaceId);
  if (session?.sessionId !== parameters.sessionId)
    throw authorityConflict(
      "The active Workspace must have one exact running Pi Session.",
    );
  return {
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

const insertPreparedRelay = (input: {
  readonly command: PrepareVoicePiRelayInput;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly snapshot: RelaySnapshot;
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
      createHash("sha256").update(input.command.parameters.body).digest("hex"),
      input.snapshot.workspaceId,
      BigInt(input.snapshot.workspaceRevision),
      BigInt(input.snapshot.contextRevision),
      input.snapshot.sessionId,
      input.snapshot.piSessionId,
      input.recordedAt,
      input.recordedAt,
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
  database.exec("BEGIN IMMEDIATE");
  try {
    const concurrent = idempotentRelay(database, input);
    if (concurrent !== undefined) {
      database.exec("COMMIT");
      return concurrent;
    }
    const snapshot = validateAuthority(database, parameters);
    insertPreparedRelay({ command: input, database, recordedAt, snapshot });
    database.exec("COMMIT");
    return { delivery: "new", phase: "prepared" };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

const requireCurrentPiSession = (
  record: RelayRecord,
  authority: RelaySnapshot,
): void => {
  if (authority.piSessionId === record.piSessionId) return;
  throw authorityConflict(
    "The Pi runtime Session changed before relay dispatch.",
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
  const authority = validateAuthority(database, parameters);
  requireCurrentPiSession(record, authority);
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
