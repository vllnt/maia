import * as Schema from "effect/Schema";

import {
  MAIA_SUPPORTED_PROTOCOL_VERSIONS,
  PROTOCOL_ERROR_CODE_PATTERN,
  PROTOCOL_IDENTIFIER_PATTERN,
} from "./policy.js";

export const protocolVersionEffectSchema = Schema.Literals(
  MAIA_SUPPORTED_PROTOCOL_VERSIONS,
);

export const protocolIdentifierEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 128),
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
  Schema.isBetweenLength(1, 64),
  Schema.isPattern(PROTOCOL_ERROR_CODE_PATTERN),
);

/**
 * What a refusal names as fields, on the error a request fails with and on
 * the `refusal` of a placement read: one vocabulary under one set of rules,
 * so a client matches both alike.
 */
export const protocolRefusalFields = {
  code: protocolErrorCodeEffectSchema,
  /**
   * The headroom the machine is short of, or could not read: always present
   * when `saturation` is `host`, never otherwise. On an error the measured
   * and required figures stay in `message`, which a client shows and never
   * parses.
   */
  resource: Schema.optional(Schema.Literals(["cpu", "disk", "memory"])),
  /**
   * What is full when `code` is `saturated`: `admission`, the Node's request
   * slots, frees within moments; `account`, an account's Session slots or its
   * vendor limit, holds until a Session ends or the limit resets; `host`, the
   * machine's CPU, memory or disk headroom, holds until the machine frees it.
   */
  saturation: Schema.optional(
    Schema.Literals(["admission", "account", "host"]),
  ),
};

type ProtocolRefusal = {
  readonly code: string;
  readonly resource?: string;
  readonly saturation?: string;
};

/** The rules that hold `protocolRefusalFields` together, wherever they appear. */
export const protocolRefusalChecks = [
  Schema.makeFilter(
    (refusal: ProtocolRefusal) =>
      refusal.saturation === undefined || refusal.code === "saturated",
    { expected: "a saturation kind only on a saturated error" },
  ),
  Schema.makeFilter(
    (refusal: ProtocolRefusal) =>
      refusal.resource === undefined || refusal.saturation === "host",
    { expected: "a resource only on a host saturation" },
  ),
  Schema.makeFilter(
    (refusal: ProtocolRefusal) =>
      refusal.saturation !== "host" || refusal.resource !== undefined,
    { expected: "a resource on every host saturation" },
  ),
] as const;

export const protocolErrorEffectSchema = Schema.Struct({
  ...protocolRefusalFields,
  message: Schema.String.check(Schema.isBetweenLength(1, 1024)),
  retryable: Schema.Boolean,
}).check(...protocolRefusalChecks);

/**
 * Why a Session or a turn failed: a protocol error code and a short message
 * Maia wrote. It never carries vendor output, credentials or paths a client
 * did not already send.
 */
export const failureDetailEffectSchema = Schema.Struct({
  code: protocolErrorCodeEffectSchema,
  message: Schema.String.check(Schema.isBetweenLength(1, 256)),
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
