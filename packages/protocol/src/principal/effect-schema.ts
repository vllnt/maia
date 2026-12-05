import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema as revision,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../envelope/effect-schema.js";
import {
  botProposalOperationEffectSchema,
  inboxConfirmationPreviewFields,
  inboxItemIdEffectSchema,
} from "../inbox/effect-schema.js";

/** The N3 role names, so one word means one thing for a paired client and a bot. */
const role = Schema.Literals(["operator", "reader"]);

/** A bot's name: lowercase letters, digits and hyphens, starting with a letter. */
const name = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u));

/** What a person changes: a new bot with one role, or the end of one bot by its exact ID. */
const change = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("create"), name, role }),
  Schema.Struct({ kind: Schema.Literal("revoke"), principalId: id }),
]);

/** A bot's token: 32 random bytes in canonical base64url. */
const token = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));

const confirmation = {
  change,
  commandId: id,
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  revision,
  validUntil: at,
};

/** One principal as `show` lists it; no digest or token is ever listed. */
const principal = Schema.Struct({
  createdAt: at,
  kind: Schema.Literal("bot"),
  name,
  principalId: id,
  revokedAt: Schema.optional(at),
  role,
  state: Schema.Literals(["active", "revoked"]),
});

export const principalShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("node.principal.show"),
  principals: Schema.Array(principal).check(Schema.isMaxLength(100)),
});

export const principalPreviewParametersEffectSchema = Schema.Struct({
  change,
  commandId: id,
});
export const principalPreviewResultEffectSchema = Schema.Struct({
  ...confirmation,
  method: Schema.Literal("node.principal.preview"),
});

export const principalConfirmParametersEffectSchema =
  Schema.Struct(confirmation);
export const principalConfirmResultEffectSchema = Schema.Struct({
  method: Schema.Literal("node.principal.confirm"),
  name,
  principalId: id,
  receiptId: id,
  replayed: Schema.Boolean,
  revision,
  role,
  state: Schema.Literals(["active", "revoked"]),
  /** A new bot's token, in the first confirmation alone: a replay never carries it. */
  token: Schema.optional(token),
});

export const principalRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("node.principal.show"),
    parameters: Schema.Record(Schema.String, Schema.Never),
  }),
  Schema.Struct({
    method: Schema.Literal("node.principal.preview"),
    parameters: principalPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.principal.confirm"),
    parameters: principalConfirmParametersEffectSchema,
  }),
]);
export const principalResultEffectSchema = Schema.Union([
  principalShowResultEffectSchema,
  principalPreviewResultEffectSchema,
  principalConfirmResultEffectSchema,
]);

/**
 * What an MCP tool that would change something answers a bot: the operation
 * did not run and holds no receipt. The Node stored the proposal as a
 * confirmation item in the inbox of the bot's person (B4), named by `itemId`,
 * and the preview repeats what that person reads and confirms.
 */
export const botConfirmationRequiredEffectSchema = Schema.Struct({
  confirmation: Schema.Struct({
    by: Schema.Literal("person"),
    itemId: inboxItemIdEffectSchema,
  }),
  operation: botProposalOperationEffectSchema,
  preview: Schema.Struct(inboxConfirmationPreviewFields),
  principalId: id,
  status: Schema.Literal("confirmation_required"),
});
