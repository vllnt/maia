import * as Schema from "effect/Schema";

import {
  approvalDecisionConsistentEffectFilter,
  approvalDecisionFieldsEffectSchema,
  approvalEffectSchema,
} from "../approval/effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema as revision,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../envelope/effect-schema.js";
import { secretNameEffectSchema } from "../secret/effect-schema.js";

export const INBOX_SCHEMA_VERSION = "maia.inbox/v1";
export const INBOX_AGGREGATE_TYPE = "inbox_item";
export const MAX_INBOX_PAGE_SIZE = 50;

export const inboxItemIdEffectSchema = id.check(
  Schema.isPattern(/^inbox_[a-f0-9]{32}$/u),
);
/**
 * What waits for a person; `confirmation` items come from bot confirmation
 * routing (B4), and `secret_request` is a secret a Session asks for by name.
 */
export const inboxKindEffectSchema = Schema.Literals([
  "approval",
  "confirmation",
  "failed_turn",
  "finished_session",
  "question",
  "secret_request",
]);
const stateEffectSchema = Schema.Literals(["open", "settled", "snoozed"]);

const isPrompt = (kind: string): boolean =>
  kind === "approval" || kind === "question";

/**
 * One thing that waits for one person. It names its source by ID and carries
 * no text: `inbox.show` returns the request a person reads. `snoozed` holds
 * until `snoozedUntil`, then the item reads `open` again. A `secret_request`
 * item names the secret and the Session that asks, and nothing else: a person
 * answers it by setting the value in the secret store, never in the inbox.
 */
export const inboxItemEffectSchema = Schema.Struct({
  approvalId: Schema.optional(id),
  createdAt: at,
  itemId: inboxItemIdEffectSchema,
  kind: inboxKindEffectSchema,
  principalId: id,
  revision,
  schemaVersion: Schema.Literal(INBOX_SCHEMA_VERSION),
  secretName: Schema.optional(secretNameEffectSchema),
  sessionId: Schema.optional(id),
  snoozedUntil: Schema.optional(at),
  state: stateEffectSchema,
  turnId: Schema.optional(id),
  updatedAt: at,
}).check(
  Schema.makeFilter(
    (value) =>
      (value.state === "snoozed") === (value.snoozedUntil !== undefined) &&
      (isPrompt(value.kind)
        ? value.approvalId !== undefined &&
          value.sessionId !== undefined &&
          value.turnId !== undefined
        : value.approvalId === undefined) &&
      (value.kind !== "failed_turn" && value.kind !== "finished_session"
        ? true
        : value.sessionId !== undefined) &&
      (value.kind === "secret_request"
        ? value.secretName !== undefined && value.sessionId !== undefined
        : value.secretName === undefined) &&
      Date.parse(value.createdAt) <= Date.parse(value.updatedAt),
    { expected: "a consistent inbox item" },
  ),
);

export const inboxListParametersEffectSchema = Schema.Struct({
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_INBOX_PAGE_SIZE, minimum: 1 }),
  ),
  /** `open` (the default) is what waits now; `snoozed` and `settled` list the others. */
  state: Schema.optional(stateEffectSchema),
});
export const inboxShowParametersEffectSchema = Schema.Struct({
  itemId: inboxItemIdEffectSchema,
});
/** An answer to the request an item holds: the approval decision, bound to the digest read. */
export const inboxRespondParametersEffectSchema = Schema.Struct({
  itemId: inboxItemIdEffectSchema,
  ...approvalDecisionFieldsEffectSchema,
}).check(approvalDecisionConsistentEffectFilter);
const change = {
  commandId: id,
  expectedRevision: revision,
  itemId: inboxItemIdEffectSchema,
};
export const inboxSettleParametersEffectSchema = Schema.Struct(change);
export const inboxSnoozeParametersEffectSchema = Schema.Struct({
  ...change,
  until: at,
});

export const inboxListResultEffectSchema = Schema.Struct({
  items: Schema.Array(inboxItemEffectSchema).check(
    Schema.isMaxLength(MAX_INBOX_PAGE_SIZE),
  ),
  method: Schema.Literal("inbox.list"),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.itemId)).size ===
      value.items.length,
    { expected: "unique inbox items" },
  ),
);
/** `approval` is the request a person reads, present for an approval or a question. */
export const inboxShowResultEffectSchema = Schema.Struct({
  approval: Schema.optional(approvalEffectSchema),
  item: inboxItemEffectSchema,
  method: Schema.Literal("inbox.show"),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.approval === undefined) ===
        (value.item.approvalId === undefined) &&
      value.approval?.approvalId === value.item.approvalId,
    { expected: "the approval the item names" },
  ),
);

const confirmed = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  item: inboxItemEffectSchema,
  receipt: commandReceiptEffectSchema,
};
const receiptMatches = (
  value: {
    readonly commandId: string;
    readonly item: typeof inboxItemEffectSchema.Type;
    readonly method: string;
    readonly receipt: typeof commandReceiptEffectSchema.Type;
  },
  target: { readonly id: string; readonly type: string },
): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === target.type &&
  value.receipt.target.id === target.id;

/** One receipt names the answer: it targets the approval the item holds, and the item settled with it. */
export const inboxRespondResultEffectSchema = Schema.Struct({
  ...confirmed,
  approval: approvalEffectSchema,
  method: Schema.Literal("inbox.respond"),
}).check(
  Schema.makeFilter(
    (value) =>
      value.approval.status !== "pending" &&
      value.item.state === "settled" &&
      value.item.approvalId === value.approval.approvalId &&
      value.approval.resolution?.actorId === value.receipt.actorId &&
      value.receipt.aggregateRevision === value.approval.revision &&
      receiptMatches(value, {
        id: value.approval.approvalId,
        type: "approval",
      }),
    { expected: "a resolved approval bound to its receipt" },
  ),
);
const changedItemFilter = Schema.makeFilter(
  (value: {
    readonly commandId: string;
    readonly item: typeof inboxItemEffectSchema.Type;
    readonly method: string;
    readonly receipt: typeof commandReceiptEffectSchema.Type;
  }) =>
    receiptMatches(value, {
      id: value.item.itemId,
      type: INBOX_AGGREGATE_TYPE,
    }),
  { expected: "an inbox item bound to its receipt" },
);
export const inboxSettleResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("inbox.settle"),
}).check(changedItemFilter);
export const inboxSnoozeResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("inbox.snooze"),
}).check(changedItemFilter);

export const inboxRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("inbox.list"),
    parameters: inboxListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("inbox.respond"),
    parameters: inboxRespondParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("inbox.settle"),
    parameters: inboxSettleParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("inbox.show"),
    parameters: inboxShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("inbox.snooze"),
    parameters: inboxSnoozeParametersEffectSchema,
  }),
]);
export const inboxResultEffectSchema = Schema.Union([
  inboxListResultEffectSchema,
  inboxRespondResultEffectSchema,
  inboxSettleResultEffectSchema,
  inboxShowResultEffectSchema,
  inboxSnoozeResultEffectSchema,
]);
