import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema as revision,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

/** A dotted IPv4 address and an unprivileged port; the Node refuses an address outside the private ranges (D-230). */
const bind = Schema.Struct({
  address: Schema.String.check(Schema.isPattern(/^\d{1,3}(?:\.\d{1,3}){3}$/u)),
  port: Schema.Int.check(Schema.isBetween({ maximum: 65_535, minimum: 1024 })),
});

/** The setting: a bind opens the private-network listener, no bind closes it. */
const change = Schema.Struct({ bind: Schema.optional(bind) });

/** Whether the listener is open, and the error code of an open that failed. */
const status = {
  code: Schema.optional(Schema.String),
  state: Schema.Literals(["failed", "listening", "off"]),
};

const confirmation = {
  change,
  commandId: id,
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  revision,
  validUntil: recordedAtEffectSchema,
};

/** No parameters: an exact empty object, which an empty `Struct` is not. */
export const reachShowParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);
export const reachShowResultEffectSchema = Schema.Struct({
  ...status,
  bind: Schema.optional(bind),
  method: Schema.Literal("node.reach.show"),
  revision,
});

export const reachPreviewParametersEffectSchema = Schema.Struct({
  change,
  commandId: id,
});
export const reachPreviewResultEffectSchema = Schema.Struct({
  ...confirmation,
  method: Schema.Literal("node.reach.preview"),
  /** D-238: a bind runs over HTTP without TLS, and each projection renders its warning from this field. */
  transport: Schema.optional(Schema.Literal("cleartext-http")),
});

export const reachConfirmParametersEffectSchema = Schema.Struct(confirmation);
export const reachConfirmResultEffectSchema = Schema.Struct({
  applied: Schema.Struct(status),
  bind: Schema.optional(bind),
  method: Schema.Literal("node.reach.confirm"),
  receiptId: id,
  replayed: Schema.Boolean,
  revision,
});

export const reachRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("node.reach.show"),
    parameters: reachShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.reach.preview"),
    parameters: reachPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.reach.confirm"),
    parameters: reachConfirmParametersEffectSchema,
  }),
]);
export const reachResultEffectSchema = Schema.Union([
  reachShowResultEffectSchema,
  reachPreviewResultEffectSchema,
  reachConfirmResultEffectSchema,
]);
