import type {
  VoicePiRelayParameters,
  VoicePiRelayPreviewParameters,
  VoicePiRelayResult,
} from "@maiaos/protocol/voice-pi-relay";
import { Schema } from "effect";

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

export type PreviewVoicePiRelayInput = {
  readonly actorId: string;
  readonly parameters: VoicePiRelayPreviewParameters;
  readonly proof: string;
};

export type PrepareVoicePiRelayInput = {
  readonly actorId: string;
  readonly parameters: VoicePiRelayParameters;
  readonly requestDigest: string;
};

export type RelaySnapshot = {
  readonly activationCommandId: string;
  readonly contextRevision: string;
  readonly piSessionId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly workspaceRevision: string;
};

export type RelayRecord = Omit<RelaySnapshot, "activationCommandId"> & {
  readonly actorId: string;
  readonly commandId: string;
  readonly inputDigest: string;
  readonly phase: VoicePiRelayPhase;
  readonly requestDigest: string;
};

export type PreviewRecord = RelaySnapshot & {
  readonly actorId: string;
  readonly bodyIntentDigest: string;
  readonly commandId: string;
  readonly consumedAt?: string;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly method: typeof VOICE_PI_RELAY_METHOD;
  readonly proofDigest: string;
};

export const MAXIMUM_PENDING_VOICE_PI_RELAY_PREVIEWS = 1024;

export const privateIdentifierSchema = Schema.String.check(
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

export const decodePrepareInput = Schema.decodeUnknownSync(prepareInputSchema);

export const decodePreviewInput = Schema.decodeUnknownSync(previewInputSchema);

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

export const decodeEligiblePiSession = Schema.decodeUnknownSync(
  eligiblePiSessionSchema,
);

export const decodeRelayRecord = Schema.decodeUnknownSync(relayRecordSchema);

export const decodePreviewRecord =
  Schema.decodeUnknownSync(previewRecordSchema);

export const decodeRelayIdentityRow = Schema.decodeUnknownSync(
  relayIdentityRowSchema,
);
