import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

import { MAX_VOICE_PI_RELAY_BODY_BYTES } from "./policy.js";
import { VOICE_SCHEMA_VERSION } from "./version.js";

const utf8 = new TextEncoder();
const persistedRevisionEffectSchema = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const relayBodyEffectSchema = Schema.String.check(
  Schema.isLengthBetween(1, MAX_VOICE_PI_RELAY_BODY_BYTES),
  Schema.isPattern(/^[^\0]*$/u),
  Schema.makeFilter(
    (value) =>
      value.trim().length > 0 &&
      utf8.encode(value).byteLength <= MAX_VOICE_PI_RELAY_BODY_BYTES,
    { expected: "non-empty, non-NUL text encoded within 4096 UTF-8 bytes" },
  ),
);
const relayProofEffectSchema = Schema.String.check(
  Schema.isLengthBetween(43, 43),
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
);
const relayTimestampEffectSchema = recordedAtEffectSchema;

const relayIntentFields = {
  body: relayBodyEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  expectedContextRevision: persistedRevisionEffectSchema,
  expectedWorkspaceRevision: persistedRevisionEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
};

export const voicePiRelayPreviewParametersEffectSchema =
  Schema.Struct(relayIntentFields);

export const voicePiRelayParametersEffectSchema = Schema.Struct({
  ...relayIntentFields,
  proof: relayProofEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
});

export const voicePiRelayReconcileParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
});

const relayAuthorityResultFields = {
  commandId: protocolIdentifierEffectSchema,
  contextRevision: persistedRevisionEffectSchema,
  expiresAt: relayTimestampEffectSchema,
  releaseQualified: Schema.Literal(false),
  schemaVersion: Schema.Literal(VOICE_SCHEMA_VERSION),
  sessionId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: persistedRevisionEffectSchema,
};

export const voicePiRelayPreviewResultEffectSchema = Schema.Struct({
  ...relayAuthorityResultFields,
  method: Schema.Literal("voice.pi.relay.preview"),
  proof: relayProofEffectSchema,
});

export const voicePiRelayResultEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  contextRevision: persistedRevisionEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("voice.pi.relay"),
  receipt: commandReceiptEffectSchema,
  releaseQualified: Schema.Literal(false),
  schemaVersion: Schema.Literal(VOICE_SCHEMA_VERSION),
  sessionId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: persistedRevisionEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.commandId === result.commandId &&
      result.receipt.method === result.method &&
      result.receipt.target.id === result.sessionId &&
      result.receipt.target.type === "session",
    { expected: "a voice Pi relay result matching its exact Session receipt" },
  ),
);

export const voicePiRelayReconcileResultEffectSchema = Schema.Struct({
  ...relayAuthorityResultFields,
  method: Schema.Literal("voice.pi.relay.reconcile"),
  state: Schema.Literals([
    "previewed",
    "expired",
    "prepared",
    "dispatching",
    "acknowledged",
    "outcome-unknown",
  ]),
});

export const voicePiRelayRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("voice.pi.relay.preview"),
    parameters: voicePiRelayPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("voice.pi.relay"),
    parameters: voicePiRelayParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("voice.pi.relay.reconcile"),
    parameters: voicePiRelayReconcileParametersEffectSchema,
  }),
]);

export const voicePiRelaySuccessResultEffectSchema = Schema.Union([
  voicePiRelayPreviewResultEffectSchema,
  voicePiRelayResultEffectSchema,
  voicePiRelayReconcileResultEffectSchema,
]);
