import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/envelope-effect-schema.js";

import {
  connectionEffectSchema,
  connectionRevisionEffectSchema,
  MAX_CONNECTION_PAGE_SIZE,
} from "./effect-schema.js";

const mutation = {
  commandId: id,
  connection: connectionEffectSchema,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
};
const creation = Schema.Struct({
  ...mutation,
  method: Schema.Literal("connection.create"),
});
const stateChange = Schema.Struct({
  ...mutation,
  expectedRevision: connectionRevisionEffectSchema,
  method: Schema.Literal("connection.state.set"),
});
const capacityChange = Schema.Struct({
  ...mutation,
  expectedRevision: connectionRevisionEffectSchema,
  method: Schema.Literal("connection.capacity.set"),
});
const receiptMatches = (
  value:
    typeof capacityChange.Type | typeof creation.Type | typeof stateChange.Type,
): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === "connection" &&
  value.receipt.target.id === value.connection.connectionId &&
  value.receipt.aggregateRevision === value.connection.revision;

export const connectionCreateResultEffectSchema = creation.check(
  Schema.makeFilter(
    (value) => receiptMatches(value) && value.connection.revision === "1",
  ),
);
export const connectionStateSetResultEffectSchema = stateChange.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      BigInt(value.connection.revision) === BigInt(value.expectedRevision) + 1n,
  ),
);
export const connectionCapacitySetResultEffectSchema = capacityChange.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      BigInt(value.connection.revision) === BigInt(value.expectedRevision) + 1n,
  ),
);
export const connectionListResultEffectSchema = Schema.Struct({
  items: Schema.Array(connectionEffectSchema).check(
    Schema.isMaxLength(MAX_CONNECTION_PAGE_SIZE),
  ),
  method: Schema.Literal("connection.list"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.connectionId)).size ===
        value.items.length &&
      (value.nextCursor === undefined || value.items.length > 0),
  ),
);
export const connectionShowResultEffectSchema = Schema.Struct({
  connection: connectionEffectSchema,
  method: Schema.Literal("connection.show"),
});
export const connectionResultEffectSchema = Schema.Union([
  connectionCapacitySetResultEffectSchema,
  connectionCreateResultEffectSchema,
  connectionListResultEffectSchema,
  connectionShowResultEffectSchema,
  connectionStateSetResultEffectSchema,
]);
