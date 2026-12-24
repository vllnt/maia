import {
  type VoicePiRelayParameters,
  voicePiRelayParametersSchema,
} from "@maiaos/protocol/voice-pi-relay";

import {
  readSession,
  requireSessionAdmission,
} from "../../session/storage/record/index.js";
import {
  sendAuthorizedTurn,
  turnSendRequestDigest,
} from "../../session/turn/storage/index.js";
import {
  getPersistedCommand,
  type PersistedCommand,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";

import {
  boundDigest,
  managedBoundParameters,
  managedMetadata,
  managedPreviewParameters,
  managedSessionSnapshot,
  managedTurnParameters,
  type ManagedVoicePreviewInput,
} from "./managed-preview.js";
import {
  acknowledgedResult,
  proofDigest,
  readRelay,
  requireExternalRelayCommand,
  requirePreview,
  requireRecordedAtMilliseconds,
  requireRelay,
  transitionPhase,
  validateAuthority,
  voicePiRelayBodyIntentDigest,
} from "./relay-access.js";
import { consumePreview, requireSameRuntime } from "./relay-preview.js";
import {
  decodePrepareInput,
  type PrepareVoicePiRelayInput,
  type PreviewRecord,
  type RelayRecord,
  VOICE_PI_RELAY_METHOD,
  type VoicePiRelayClaim,
  type VoicePiRelayCommand,
} from "./relay-shapes.js";
import {
  authorityConflict,
  readManagedMetadata,
  type RelayDatabase,
  requireDispatchCapacity,
} from "./storage.js";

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
  database: RelayDatabase,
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

const consumeManagedConfirmation = (
  context: {
    database: RelayDatabase;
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
  database: RelayDatabase,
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
  database: RelayDatabase,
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
  database: RelayDatabase,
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

const idempotentRelay = (
  database: RelayDatabase,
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
  readonly database: RelayDatabase;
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

const prepareNewVoicePiRelay = (input: {
  readonly command: PrepareVoicePiRelayInput;
  readonly database: RelayDatabase;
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
  database: RelayDatabase,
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

const requireClaimRuntime = (input: {
  readonly database: RelayDatabase;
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
  readonly database: RelayDatabase;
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
  database: RelayDatabase,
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
