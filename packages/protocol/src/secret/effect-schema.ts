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

/** The most bytes of a request body `secret.http` sends. */
const MAX_SECRET_HTTP_REQUEST_BYTES = 64 * 1024;
/** The header a secret goes in when the person names none. */
export const DEFAULT_SECRET_HEADER = "authorization";

const isHttpsOrigin = (value: string): boolean => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && url.origin === value;
};

/**
 * The one place a secret may go: an HTTPS origin, scheme, host and port
 * as `URL.origin` prints it, with no path, user or trailing slash.
 */
export const secretOriginEffectSchema = Schema.String.check(
  Schema.isMaxLength(256),
  Schema.makeFilter(isHttpsOrigin, { expected: "an https origin" }),
);

const FORBIDDEN_SECRET_HEADERS = new Set([
  "connection",
  "content-length",
  "cookie",
  "host",
  "transfer-encoding",
]);

/** A request header name, lower case; never one the transport owns. */
export const secretHeaderEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,63}$/u),
  Schema.makeFilter((value) => !FORBIDDEN_SECRET_HEADERS.has(value), {
    expected: "a header the transport does not own",
  }),
);

/**
 * Where a stored secret may go and who may use it: set with the value, never
 * changed by an agent. The Sessions of the exact Workspace and Project may
 * use it and no other; a secret bound to no Workspace reaches no Session.
 */
const binding = {
  header: Schema.optional(secretHeaderEffectSchema),
  origin: Schema.optional(secretOriginEffectSchema),
  projectId: Schema.optional(id),
  workspaceId: Schema.optional(id),
};

export const secretRequestParametersEffectSchema = Schema.Struct({
  commandId: id,
  name: secretNameEffectSchema,
});
/**
 * `commandId` names the confirmation that follows: when that command already
 * set the name for this actor, the preview names the stored binding and its
 * confirmation replays the first receipt.
 */
export const secretSetPreviewParametersEffectSchema = Schema.Struct({
  ...binding,
  commandId: Schema.optional(id),
  name: secretNameEffectSchema,
});
/**
 * The exact preview the person read, and the value, which no preview or result
 * repeats. Its field name holds `secret`, so a telemetry or log sanitizer
 * that masks sensitive keys masks it.
 */
export const secretSetConfirmParametersEffectSchema = Schema.Struct({
  ...binding,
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
  ...binding,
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
  ...binding,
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

/** An opaque, one-use handle on a stored secret, bound to the Session that asked. */
const secretReferenceEffectSchema = Schema.String.check(
  Schema.isPattern(/^secretref_[a-f0-9]{64}$/u),
);

/** A Session asks for a reference to a secret a person set with an origin. */
export const secretReferenceParametersEffectSchema = Schema.Struct({
  name: secretNameEffectSchema,
});

/** The reference and where it may go; never the value. */
export const secretReferenceResultEffectSchema = Schema.Struct({
  expiresAt: at,
  header: secretHeaderEffectSchema,
  method: Schema.Literal("secret.reference"),
  name: secretNameEffectSchema,
  origin: secretOriginEffectSchema,
  reference: secretReferenceEffectSchema,
});

const SECRET_HTTP_METHODS = [
  "DELETE",
  "GET",
  "HEAD",
  "PATCH",
  "POST",
  "PUT",
] as const;

const httpHeaderValue = Schema.String.check(
  Schema.isMaxLength(1024),
  Schema.isPattern(/^[^\p{Cc}]*$/u),
);

/**
 * One HTTPS request the Node sends with the secret in its bound header. The
 * URL's origin must equal the bound origin; the Session never names the
 * secret's header, so it cannot move the value elsewhere.
 */
export const secretHttpParametersEffectSchema = Schema.Struct({
  body: Schema.optional(
    Schema.String.check(Schema.isMaxLength(MAX_SECRET_HTTP_REQUEST_BYTES)),
  ),
  commandId: id,
  headers: Schema.optional(
    Schema.Record(secretHeaderEffectSchema, httpHeaderValue).check(
      Schema.makeFilter((value) => Object.keys(value).length <= 16, {
        expected: "at most 16 headers",
      }),
    ),
  ),
  method: Schema.Literals(SECRET_HTTP_METHODS),
  reference: secretReferenceEffectSchema,
  url: Schema.String.check(
    Schema.isMaxLength(2048),
    Schema.makeFilter((value) => URL.canParse(value), {
      expected: "an absolute URL",
    }),
  ),
});

/**
 * The response with the secret masked, and one receipt that names the
 * Session, the secret, the origin, the method and the status. A replay
 * returns the receipt and no body.
 */
export const secretHttpResultEffectSchema = Schema.Struct({
  body: Schema.optional(Schema.String),
  commandId: id,
  contentType: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  delivery,
  method: Schema.Literal("secret.http"),
  name: secretNameEffectSchema,
  origin: secretOriginEffectSchema,
  receipt: commandReceiptEffectSchema,
  status: Schema.Int.check(Schema.isBetween({ maximum: 599, minimum: 100 })),
  truncated: Schema.Boolean,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === SECRET_AGGREGATE_TYPE &&
      value.receipt.target.id === value.name,
    { expected: "a secret use bound to its receipt" },
  ),
);

export const secretOperationRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("secret.http"),
    parameters: secretHttpParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("secret.reference"),
    parameters: secretReferenceParametersEffectSchema,
  }),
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
/** Typed by reference, so the public declarations name each result once. */
export const secretOperationResultEffectSchema: Schema.Union<
  readonly [
    typeof secretHttpResultEffectSchema,
    typeof secretReferenceResultEffectSchema,
    typeof secretRequestResultEffectSchema,
    typeof secretSetConfirmResultEffectSchema,
    typeof secretSetPreviewResultEffectSchema,
  ]
> = Schema.Union([
  secretHttpResultEffectSchema,
  secretReferenceResultEffectSchema,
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

/**
 * How a request the Node sent with a secret ended: the origin answered, or
 * answered with a redirect the Node refused, or did not answer in time, or
 * the connection or the body read failed, or the Node stopped before it
 * learned the end (`unknown`).
 */
const SECRET_USE_OUTCOMES = [
  "redirect_refused",
  "responded",
  "timeout",
  "transport_failed",
  "unknown",
] as const;

/**
 * `secret.used`: the Node sent one request with a secret, whatever its end.
 * The payload names the Session, the secret, the origin, the method, the
 * outcome and the status when the origin answered, and never a value, a URL
 * path or a body.
 */
export const secretUsedEffectSchema = Schema.Struct({
  method: Schema.Literals(SECRET_HTTP_METHODS),
  name: secretNameEffectSchema,
  origin: secretOriginEffectSchema,
  outcome: Schema.Literals(SECRET_USE_OUTCOMES),
  sessionId: id,
  status: Schema.optional(
    Schema.Int.check(Schema.isBetween({ maximum: 599, minimum: 100 })),
  ),
}).check(
  Schema.makeFilter(
    (value) => value.outcome !== "responded" || value.status !== undefined,
    { expected: "a status for a request the origin answered" },
  ),
);
