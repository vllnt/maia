import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  HOOK_EVENT_KINDS,
  hookKindEffectSchema,
} from "./hook-effect-schema.js";

export const WEBHOOK_SCHEMA_VERSION = "maia.webhook/v1";
export const WEBHOOK_AGGREGATE_TYPE = "webhook";
export const MAX_WEBHOOK_PAGE_SIZE = 100;
export const MAX_WEBHOOKS = 32;

const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));
const classCode = Schema.String.check(
  Schema.isBetweenLength(1, 64),
  Schema.isPattern(/^[a-z][a-z0-9_.-]*$/u),
);

const validUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === "" &&
      url.hostname !== ""
    );
  } catch {
    return false;
  }
};

/** Where a webhook posts: HTTP or HTTPS, no credentials in the address. */
const webhookUrl = Schema.String.check(
  Schema.isBetweenLength(8, 2048),
  Schema.makeFilter(validUrl, {
    expected: "an http(s) URL without credentials",
  }),
);

/** The environment variable of the Node that holds the signing secret; its value is never stored. */
const secretEnvironment = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Z0-9_]{0,63}$/u),
);

const filterKey = Schema.String.check(
  Schema.isPattern(/^(label\.[a-z0-9][a-z0-9_.-]{0,31}|project|node)$/u),
);
const filterValue = Schema.String.check(
  Schema.isBetweenLength(1, 256),
  Schema.isPattern(/^[^\p{Cc}]*$/u),
);
const webhookFilter = Schema.Struct({ key: filterKey, value: filterValue });

export const webhookSpecEffectSchema = Schema.Struct({
  allowPrivate: Schema.Boolean,
  events: Schema.Array(hookKindEffectSchema).check(
    Schema.isBetweenLength(1, HOOK_EVENT_KINDS.length),
    Schema.makeFilter((events) => new Set(events).size === events.length),
  ),
  filters: Schema.Array(webhookFilter).check(
    Schema.isMaxLength(8),
    Schema.makeFilter(
      (filters) =>
        new Set(filters.map((item) => item.key)).size === filters.length,
    ),
  ),
  secretEnv: secretEnvironment,
  url: webhookUrl,
});

export const webhookRecordEffectSchema = Schema.Struct({
  actorId: id,
  createdAt: recordedAtEffectSchema,
  droppedParked: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** The oldest journal sequence that remained when a reset skipped events; absent until one happens. */
  gapOldest: Schema.optional(Schema.String),
  /** How often the journal expired events this hook had not read yet. */
  gapResets: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  id,
  lastErrorClass: Schema.optional(classCode),
  revision,
  schemaVersion: Schema.Literal(WEBHOOK_SCHEMA_VERSION),
  spec: webhookSpecEffectSchema,
  state: Schema.Literals(["active", "removed"]),
  updatedAt: recordedAtEffectSchema,
});

export const deliveryStateEffectSchema = Schema.Literals([
  "dead",
  "delivered",
  "denied",
  "expired",
  "in_flight",
  "pending",
  "retry",
]);

export const webhookDeliveryEffectSchema = Schema.Struct({
  attempts: Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 0 })),
  createdAt: recordedAtEffectSchema,
  errorClass: Schema.optional(classCode),
  eventId: id,
  id,
  kind: hookKindEffectSchema,
  nextAttemptAt: Schema.optional(recordedAtEffectSchema),
  state: deliveryStateEffectSchema,
  updatedAt: recordedAtEffectSchema,
  webhookId: id,
});

const page = {
  afterCursor: Schema.optional(id),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_WEBHOOK_PAGE_SIZE, minimum: 1 }),
  ),
};

export const webhooksListParametersEffectSchema = Schema.Struct(page);
export const webhooksListResultEffectSchema = Schema.Struct({
  items: Schema.Array(webhookRecordEffectSchema).check(
    Schema.isMaxLength(MAX_WEBHOOK_PAGE_SIZE),
  ),
  method: Schema.Literal("webhooks.list"),
  nextCursor: Schema.optional(id),
});

/** Parked and denied deliveries are what an operator needs, so `failedOnly` lists those. */
export const webhooksDeliveriesParametersEffectSchema = Schema.Struct({
  ...page,
  failedOnly: Schema.optional(Schema.Boolean),
  webhookId: Schema.optional(id),
});
export const webhooksDeliveriesResultEffectSchema = Schema.Struct({
  items: Schema.Array(webhookDeliveryEffectSchema).check(
    Schema.isMaxLength(MAX_WEBHOOK_PAGE_SIZE),
  ),
  method: Schema.Literal("webhooks.deliveries"),
  nextCursor: Schema.optional(id),
});

const targeted = { expectedRevision: revision, webhookId: id };
/** A change names one exact webhook at its revision, or one delivery to send again (its webhook follows from the delivery). */
export const webhookChangeEffectSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("add"), spec: webhookSpecEffectSchema }),
  Schema.Struct({ ...targeted, kind: Schema.Literal("remove") }),
  Schema.Struct({ ...targeted, kind: Schema.Literal("test") }),
  Schema.Struct({
    deliveryId: id,
    expectedRevision: revision,
    kind: Schema.Literal("redeliver"),
  }),
]);

const change = { change: webhookChangeEffectSchema, commandId: id };
const confirmation = { inputDigest: digest, proof };

export const webhooksChangePreviewParametersEffectSchema =
  Schema.Struct(change);
export const webhooksChangeConfirmParametersEffectSchema = Schema.Struct({
  ...change,
  ...confirmation,
});

/** The preview names the webhook and its destination, and counts the deliveries a removal deletes. */
export const webhooksChangePreviewResultEffectSchema = Schema.Struct({
  ...change,
  ...confirmation,
  actorId: id,
  current: Schema.optional(webhookRecordEffectSchema),
  deletesDeliveries: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
  method: Schema.Literal("webhooks.change.preview"),
  webhookId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      Date.parse(value.issuedAt) < Date.parse(value.expiresAt) &&
      (value.change.kind === "add"
        ? value.current === undefined
        : (value.change.kind === "redeliver" ||
            value.change.webhookId === value.webhookId) &&
          value.current?.id === value.webhookId &&
          value.current.revision === value.change.expectedRevision),
    { expected: "a forward-timed preview of the webhook a change names" },
  ),
);

export const webhooksChangeConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  deliveryId: Schema.optional(id),
  inputDigest: digest,
  kind: Schema.Literals(["add", "redeliver", "remove", "test"]),
  method: Schema.Literal("webhooks.change.confirm"),
  receipt: commandReceiptEffectSchema,
  webhook: webhookRecordEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.actorId === value.actorId &&
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === WEBHOOK_AGGREGATE_TYPE &&
      value.receipt.target.id === value.webhook.id &&
      value.receipt.aggregateRevision === value.webhook.revision &&
      value.receipt.createdAt === value.webhook.updatedAt,
    { expected: "a confirmed change bound to its webhook and receipt" },
  ),
);

export const webhooksRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("webhooks.list"),
    parameters: webhooksListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("webhooks.deliveries"),
    parameters: webhooksDeliveriesParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("webhooks.change.preview"),
    parameters: webhooksChangePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("webhooks.change.confirm"),
    parameters: webhooksChangeConfirmParametersEffectSchema,
  }),
]);
export const webhooksResultEffectSchema = Schema.Union([
  webhooksListResultEffectSchema,
  webhooksDeliveriesResultEffectSchema,
  webhooksChangePreviewResultEffectSchema,
  webhooksChangeConfirmResultEffectSchema,
]);
