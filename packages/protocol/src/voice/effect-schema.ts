import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope-effect-schema.js";

import { MAX_VOICE_PI_RELAY_BODY_BYTES } from "./policy.js";
import { VOICE_SCHEMA_VERSION } from "./version.js";

const utf8 = new TextEncoder();
const persistedRevisionEffectSchema = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const relayBodyEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.trim().length > 0 &&
      !value.includes("\0") &&
      utf8.encode(value).byteLength <= MAX_VOICE_PI_RELAY_BODY_BYTES,
    { expected: "non-empty, non-NUL text encoded within 4096 UTF-8 bytes" },
  ),
);

export const voicePiRelayParametersEffectSchema = Schema.Struct({
  body: relayBodyEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  expectedContextRevision: persistedRevisionEffectSchema,
  expectedWorkspaceRevision: persistedRevisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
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
      result.receipt.aggregateRevision === result.workspaceRevision &&
      result.receipt.target.id === result.workspaceId &&
      result.receipt.target.type === "workspace",
    { expected: "a voice Pi relay result matching its Workspace receipt" },
  ),
);

export const voiceRequestPayloadEffectSchema = Schema.Struct({
  method: Schema.Literal("voice.pi.relay"),
  parameters: voicePiRelayParametersEffectSchema,
});

export const voiceSuccessResultEffectSchema = voicePiRelayResultEffectSchema;
