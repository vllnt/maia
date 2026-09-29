import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

import { VOICE_MANAGED_TURN_SCHEMA_VERSION } from "./version.js";
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const text = Schema.String.check(
  Schema.isLengthBetween(1, 4096),
  Schema.isPattern(/^[^\0]*$/u),
  Schema.makeFilter(
    (value) =>
      value.trim().length > 0 &&
      new TextEncoder().encode(value).byteLength <= 4096,
  ),
);
const fields = {
  expectedSessionRevision: revision,
  projectId: protocolIdentifierEffectSchema,
  scopeId: protocolIdentifierEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  systemPromptSha256: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  toolCallId: protocolIdentifierEffectSchema,
  utterance: text,
};
export const voiceManagedTurnPreviewParametersEffectSchema =
  Schema.Struct(fields);
export const voiceManagedTurnConfirmParametersEffectSchema = Schema.Struct({
  ...fields,
  confirmation: Schema.Struct({
    action: Schema.Literal("turn.send"),
    commandId: protocolIdentifierEffectSchema,
    inputDigest: digest,
    proof,
    sessionId: protocolIdentifierEffectSchema,
  }),
});
export const voiceManagedTurnPreviewResultEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  contextRevision: revision,
  expectedSessionRevision: revision,
  expiresAt: recordedAtEffectSchema,
  inputDigest: digest,
  kind: Schema.Literal("confirmation-required"),
  method: Schema.Literal("voice.managed-turn.preview"),
  projectId: protocolIdentifierEffectSchema,
  proof,
  releaseQualified: Schema.Literal(false),
  schemaVersion: Schema.Literal(VOICE_MANAGED_TURN_SCHEMA_VERSION),
  sessionId: protocolIdentifierEffectSchema,
  target: Schema.Literal("pi-managed"),
  turnInput: text,
  voiceSessionId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: revision,
});
export const voiceManagedTurnRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("voice.managed-turn.preview"),
    parameters: voiceManagedTurnPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("voice.managed-turn.confirm"),
    parameters: voiceManagedTurnConfirmParametersEffectSchema,
  }),
]);
