import * as Schema from "effect/Schema";

import {
  MAIA_PROTOCOL_VERSION,
  PROTOCOL_ERROR_CODE_PATTERN,
  PROTOCOL_IDENTIFIER_PATTERN,
} from "./policy.js";

export const protocolVersionEffectSchema = Schema.Literal(
  MAIA_PROTOCOL_VERSION,
);

export const protocolIdentifierEffectSchema = Schema.String.check(
  Schema.isLengthBetween(1, 128),
  Schema.isPattern(PROTOCOL_IDENTIFIER_PATTERN),
);

export const protocolMessageKindEffectSchema = Schema.Literals([
  "request",
  "response",
  "event",
]);

export const protocolEnvelopeEffectSchema = Schema.Struct({
  correlationId: Schema.optional(protocolIdentifierEffectSchema),
  kind: protocolMessageKindEffectSchema,
  messageId: protocolIdentifierEffectSchema,
  payload: Schema.Unknown,
  protocolVersion: protocolVersionEffectSchema,
});

export const protocolRequestEnvelopeEffectSchema = Schema.Struct({
  correlationId: Schema.optional(protocolIdentifierEffectSchema),
  kind: Schema.Literal("request"),
  messageId: protocolIdentifierEffectSchema,
  payload: Schema.Unknown,
  protocolVersion: protocolVersionEffectSchema,
});

export const protocolSuccessEnvelopeEffectSchema = Schema.Struct({
  correlationId: Schema.optional(protocolIdentifierEffectSchema),
  kind: Schema.Literal("response"),
  messageId: protocolIdentifierEffectSchema,
  payload: Schema.Struct({
    ok: Schema.Literal(true),
    result: Schema.Unknown,
  }),
  protocolVersion: protocolVersionEffectSchema,
});

export const protocolErrorCodeEffectSchema = Schema.String.check(
  Schema.isLengthBetween(1, 64),
  Schema.isPattern(PROTOCOL_ERROR_CODE_PATTERN),
);

export const protocolErrorEffectSchema = Schema.Struct({
  code: protocolErrorCodeEffectSchema,
  message: Schema.String.check(Schema.isLengthBetween(1, 1024)),
  retryable: Schema.Boolean,
});

export const protocolErrorEnvelopeEffectSchema = Schema.Struct({
  correlationId: Schema.optional(protocolIdentifierEffectSchema),
  kind: Schema.Literal("response"),
  messageId: protocolIdentifierEffectSchema,
  payload: Schema.Struct({
    error: protocolErrorEffectSchema,
    ok: Schema.Literal(false),
  }),
  protocolVersion: protocolVersionEffectSchema,
});

export { displayNameEffectSchema } from "./display-name-effect-schema.js";
export { recordedAtEffectSchema } from "./recorded-at.js";
export { aggregateRevisionEffectSchema } from "./revision-effect-schema.js";
