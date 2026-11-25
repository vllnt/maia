import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema as revision,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../envelope/effect-schema.js";

export const SECRET_SCHEMA_VERSION = "maia.secret/v1";
/** A secret's journal stream: its name is the ID, and revision 1 means a value sits in the store. */
export const SECRET_AGGREGATE_TYPE = "secret";
/** How long a preview binds a confirmation. */
export const SECRET_PREVIEW_TTL_MILLISECONDS = 5 * 60 * 1000;
export const MAX_SECRET_VALUE_LENGTH = 2048;

/** What an agent asks for and a person sets: a name, never a value. */
export const secretNameEffectSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u),
);

/**
 * A secret value: text without control characters, a line feed excepted so a
 * key file fits. The Node also holds it to the byte limit of its own secret
 * store. `secret.set.confirm` alone carries one; no result, event, receipt or
 * inbox card does.
 */
const secretValueEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_SECRET_VALUE_LENGTH),
  Schema.isPattern(/^(?:[^\p{Cc}]|\n)+$/u),
);

const digestEffectSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);

export const secretRequestParametersEffectSchema = Schema.Struct({
  commandId: id,
  name: secretNameEffectSchema,
});
export const secretSetPreviewParametersEffectSchema = Schema.Struct({
  name: secretNameEffectSchema,
});
/**
 * The exact preview the person read, and the value, which no preview or result
 * repeats. Its field name holds `secret`, so a telemetry or log sanitizer
 * that masks sensitive keys masks it.
 */
export const secretSetConfirmParametersEffectSchema = Schema.Struct({
  commandId: id,
  expectedRevision: revision,
  expiresAt: at,
  inputDigest: digestEffectSchema,
  name: secretNameEffectSchema,
  secretValue: secretValueEffectSchema,
});

const delivery = Schema.Literals(["duplicate", "new"]);

/** The card the person finds in their inbox: one receipt names it, and no text. */
export const secretRequestResultEffectSchema = Schema.Struct({
  commandId: id,
  delivery,
  itemId: id,
  method: Schema.Literal("secret.request"),
  name: secretNameEffectSchema,
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === "inbox_item" &&
      value.receipt.target.id === value.itemId,
    { expected: "a secret request bound to its receipt" },
  ),
);

/** What a confirmation binds: the exact operation, the actor, the secret's revision and the expiry. */
export const secretSetPreviewResultEffectSchema = Schema.Struct({
  actorId: id,
  expectedRevision: Schema.Literal("0"),
  expiresAt: at,
  inputDigest: digestEffectSchema,
  issuedAt: at,
  method: Schema.Literal("secret.set.preview"),
  name: secretNameEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => Date.parse(value.issuedAt) < Date.parse(value.expiresAt),
    { expected: "a preview that has not expired when issued" },
  ),
);

/** One receipt names the secret the person set, never its value. */
export const secretSetConfirmResultEffectSchema = Schema.Struct({
  commandId: id,
  delivery,
  inputDigest: digestEffectSchema,
  method: Schema.Literal("secret.set.confirm"),
  name: secretNameEffectSchema,
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === SECRET_AGGREGATE_TYPE &&
      value.receipt.target.id === value.name &&
      value.receipt.aggregateRevision === "1",
    { expected: "a stored secret bound to its receipt" },
  ),
);

export const secretOperationRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("secret.request"),
    parameters: secretRequestParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("secret.set.confirm"),
    parameters: secretSetConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("secret.set.preview"),
    parameters: secretSetPreviewParametersEffectSchema,
  }),
]);
export const secretOperationResultEffectSchema = Schema.Union([
  secretRequestResultEffectSchema,
  secretSetConfirmResultEffectSchema,
  secretSetPreviewResultEffectSchema,
]);

/**
 * `secret.requested`: a Session asked for a secret. The payload names the
 * card, the secret and the Session, and never a value; the journal refuses
 * any other field.
 */
export const secretRequestedEffectSchema = Schema.Struct({
  itemId: id,
  name: secretNameEffectSchema,
  sessionId: id,
});

/**
 * `secret.set`: a person set the secret in the Node's secret store. The
 * payload names the person and the secret, and never a value.
 */
export const secretSetEffectSchema = Schema.Struct({
  actorId: id,
  name: secretNameEffectSchema,
});
