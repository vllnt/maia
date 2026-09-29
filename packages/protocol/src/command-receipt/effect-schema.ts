import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

import {
  MAX_RECEIPT_LIST_PAGE_SIZE,
  RECEIPT_LIST_FILTER_METHODS,
} from "./policy.js";
import { COMMAND_RECEIPT_SCHEMA_VERSION } from "./version.js";

export const commandReceiptEffectSchema = Schema.Struct({
  actorId: protocolIdentifierEffectSchema,
  aggregateRevision: aggregateRevisionEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  createdAt: recordedAtEffectSchema,
  eventCursor: aggregateRevisionEffectSchema,
  method: protocolIdentifierEffectSchema,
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
  method: Schema.Literal("receipt.get"),
  receipt: commandReceiptEffectSchema,
  result: Schema.Unknown,
});

export const receiptListCursorEffectSchema = protocolIdentifierEffectSchema;

export const receiptListMethodFilterEffectSchema = Schema.Literals(
  RECEIPT_LIST_FILTER_METHODS,
);

export const receiptListItemMethodEffectSchema = protocolIdentifierEffectSchema;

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

const receiptListParametersStructEffectSchema = Schema.Struct({
  actor: Schema.optional(protocolIdentifierEffectSchema),
  afterCursor: Schema.optional(receiptListCursorEffectSchema),
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(MAX_RECEIPT_LIST_PAGE_SIZE),
  ),
  method: Schema.optional(receiptListMethodFilterEffectSchema),
  since: Schema.optional(recordedAtEffectSchema),
  until: Schema.optional(recordedAtEffectSchema),
});

export const receiptListParametersEffectSchema =
  receiptListParametersStructEffectSchema.check(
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
