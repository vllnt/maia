import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import { MAX_RECEIPT_LIST_PAGE_SIZE } from "./policy.js";
import { COMMAND_RECEIPT_SCHEMA_VERSION } from "./version.js";

export const commandReceiptEffectSchema = Schema.Struct({
  actorId: protocolIdentifierEffectSchema,
  aggregateRevision: aggregateRevisionEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  createdAt: recordedAtEffectSchema,
  eventCursor: aggregateRevisionEffectSchema,
  method: protocolIdentifierEffectSchema,
  /**
   * The bot whose proposal the actor, a person, confirmed or denied (B4): the
   * receipt names both principals. Absent when the actor acted alone.
   */
  proposedBy: Schema.optional(protocolIdentifierEffectSchema),
  receiptId: protocolIdentifierEffectSchema,
  schemaVersion: Schema.Literal(COMMAND_RECEIPT_SCHEMA_VERSION),
  state: Schema.Literal("succeeded"),
  target: Schema.Struct({
    id: protocolIdentifierEffectSchema,
    type: protocolIdentifierEffectSchema,
  }),
  updatedAt: recordedAtEffectSchema,
});

export const receiptGetParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
});

export const receiptGetResultEffectSchema = Schema.Struct({
  /** True when a prune removed the event the receipt points at. */
  eventsPruned: Schema.optional(Schema.Literal(true)),
  method: Schema.Literal("receipt.get"),
  receipt: commandReceiptEffectSchema,
  result: Schema.Unknown,
});

export const receiptListCursorEffectSchema = protocolIdentifierEffectSchema;

const receiptListItemMethodEffectSchema = protocolIdentifierEffectSchema;

const receiptListWindowIsInclusive = (input: {
  readonly since?: string;
  readonly until?: string;
}): boolean => {
  if (input.since === undefined || input.until === undefined) return true;
  const since = DateTime.make(input.since);
  const until = DateTime.make(input.until);
  return (
    Option.isSome(since) &&
    Option.isSome(until) &&
    DateTime.toEpochMillis(since.value) <= DateTime.toEpochMillis(until.value)
  );
};

/**
 * `receipt.list` parameters around the method filter, which the local-node
 * composition supplies from the feature registry's receipt classification.
 */
export const makeReceiptListParametersEffectSchema = <
  const TMethodFilter extends Schema.Top,
>(
  methodFilter: TMethodFilter,
) =>
  Schema.Struct({
    actor: Schema.optional(protocolIdentifierEffectSchema),
    afterCursor: Schema.optional(receiptListCursorEffectSchema),
    limit: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(MAX_RECEIPT_LIST_PAGE_SIZE),
    ),
    method: Schema.optional(methodFilter),
    since: Schema.optional(recordedAtEffectSchema),
    until: Schema.optional(recordedAtEffectSchema),
  }).check(
    Schema.makeFilter(receiptListWindowIsInclusive, {
      expected: "an inclusive since/until recorded-at range",
    }),
  );

export const receiptListItemEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  createdAt: recordedAtEffectSchema,
  method: receiptListItemMethodEffectSchema,
  receiptId: protocolIdentifierEffectSchema,
  state: Schema.Literal("succeeded"),
  target: Schema.Struct({
    id: protocolIdentifierEffectSchema,
    type: protocolIdentifierEffectSchema,
  }),
});

export const receiptListResultEffectSchema = Schema.Struct({
  items: Schema.Array(receiptListItemEffectSchema).check(
    Schema.isMaxLength(MAX_RECEIPT_LIST_PAGE_SIZE),
  ),
  method: Schema.Literal("receipt.list"),
  nextCursor: Schema.optional(receiptListCursorEffectSchema),
});
