import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema as revision,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../envelope/effect-schema.js";

const role = Schema.Literals(["operator", "reader"]);

/** What a person changes: a one-time code for one role, or the end of one pairing by its exact ID. */
const change = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("create"), role }),
  Schema.Struct({ kind: Schema.Literal("revoke"), pairingId: id }),
]);

/** The code and the credential share one format, so a single transport check serves both. */
const secret = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));

const confirmation = {
  change,
  commandId: id,
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  revision,
  validUntil: at,
};

/** One pairing as `show` lists it; no digest, code or credential is ever listed. */
const pairing = Schema.Struct({
  clientId: Schema.optional(id),
  createdAt: at,
  /** The code's expiry while pending, the credential's once redeemed. */
  expiresAt: at,
  pairingId: id,
  role,
  state: Schema.Literals(["active", "expired", "pending", "revoked"]),
});

export const pairingShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("node.pairing.show"),
  pairings: Schema.Array(pairing).check(Schema.isMaxLength(100)),
});

export const pairingPreviewParametersEffectSchema = Schema.Struct({
  change,
  commandId: id,
});
export const pairingPreviewResultEffectSchema = Schema.Struct({
  ...confirmation,
  method: Schema.Literal("node.pairing.preview"),
});

export const pairingConfirmParametersEffectSchema = Schema.Struct(confirmation);
export const pairingConfirmResultEffectSchema = Schema.Struct({
  /** A new pairing's one-time code, in the first confirmation alone: a replay never carries it. */
  code: Schema.optional(secret),
  expiresAt: Schema.optional(at),
  method: Schema.Literal("node.pairing.confirm"),
  pairingId: id,
  receiptId: id,
  replayed: Schema.Boolean,
  revision,
  role,
  state: Schema.Literals(["pending", "revoked"]),
});

/** The request a client makes with its code instead of a credential: the Node binds the new credential to this client ID. */
export const pairingRedeemParametersEffectSchema = Schema.Struct({
  clientId: id,
  commandId: id,
});
export const pairingRedeemResultEffectSchema = Schema.Struct({
  clientId: id,
  /** The credential, in the first redemption alone: the Node keeps its digest and a replay never carries it. */
  credential: Schema.optional(secret),
  expiresAt: at,
  method: Schema.Literal("node.pairing.redeem"),
  pairingId: id,
  receiptId: id,
  replayed: Schema.Boolean,
  role,
});

export const pairingRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("node.pairing.show"),
    parameters: Schema.Record(Schema.String, Schema.Never),
  }),
  Schema.Struct({
    method: Schema.Literal("node.pairing.preview"),
    parameters: pairingPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.pairing.confirm"),
    parameters: pairingConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.pairing.redeem"),
    parameters: pairingRedeemParametersEffectSchema,
  }),
]);
export const pairingResultEffectSchema = Schema.Union([
  pairingShowResultEffectSchema,
  pairingPreviewResultEffectSchema,
  pairingConfirmResultEffectSchema,
  pairingRedeemResultEffectSchema,
]);
