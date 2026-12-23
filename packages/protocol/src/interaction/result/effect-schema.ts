import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../../envelope/effect-schema.js";
import { interactionRevisionEffectSchema } from "../request/effect-schema.js";

import {
  interactionDetailEffectSchema,
  interactionDigestEffectSchema,
  interactionProjectionEffectSchema,
} from "./projection-effect-schema.js";

export const MAX_INTERACTION_RESULT_BYTES = 65_536;

const encoder = new TextEncoder();
// Node pages must stop before this encoded bound, even when the row limit permits more.
const bounded = Schema.makeFilter(
  (value: unknown) =>
    encoder.encode(JSON.stringify(value)).byteLength <=
    MAX_INTERACTION_RESULT_BYTES,
);
const mutation = {
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: interactionDigestEffectSchema,
  receipt: commandReceiptEffectSchema,
};
const creation = Schema.Struct({
  ...mutation,
  interaction: interactionProjectionEffectSchema,
  method: Schema.Literal("interaction.create"),
});
const cancellation = Schema.Struct({
  ...mutation,
  expectedRevision: interactionRevisionEffectSchema,
  interaction: interactionProjectionEffectSchema,
  method: Schema.Literal("interaction.cancel"),
});
const response = Schema.Struct({
  ...mutation,
  expectedRevision: interactionRevisionEffectSchema,
  interaction: interactionDetailEffectSchema,
  method: Schema.Literal("interaction.respond"),
});
const receiptMatches = (
  value: typeof cancellation.Type | typeof creation.Type | typeof response.Type,
): boolean => {
  const { actorId, commandId, interaction, method, receipt } = value;
  return (
    actorId === interaction.requestingActorId &&
    receipt.actorId === actorId &&
    receipt.commandId === commandId &&
    receipt.method === method &&
    receipt.target.type === "interaction" &&
    receipt.target.id === interaction.interactionId &&
    receipt.aggregateRevision === interaction.revision &&
    receipt.createdAt === receipt.updatedAt &&
    Date.parse(receipt.createdAt) >= Date.parse(interaction.createdAt) &&
    (interaction.expiresAt === null ||
      Date.parse(receipt.createdAt) < Date.parse(interaction.expiresAt))
  );
};
export const interactionCreateResultEffectSchema = creation.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.interaction.lifecycleStatus === "pending" &&
      value.receipt.createdAt === value.interaction.createdAt,
  ),
  bounded,
);
export const interactionCancelResultEffectSchema = cancellation.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.interaction.lifecycleStatus === "cancelled" &&
      BigInt(value.interaction.revision) ===
        BigInt(value.expectedRevision) + 1n,
  ),
  bounded,
);
export const interactionRespondResultEffectSchema = response.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.interaction.lifecycleStatus === "answered" &&
      value.receipt.createdAt === value.interaction.answeredAt &&
      BigInt(value.interaction.revision) ===
        BigInt(value.expectedRevision) + 1n,
  ),
  bounded,
);
export const interactionListResultEffectSchema = Schema.Struct({
  items: Schema.Array(interactionProjectionEffectSchema).check(
    Schema.isMaxLength(100),
  ),
  method: Schema.Literal("interaction.list"),
  nextCursor: Schema.optional(id),
  projectId: id,
  sessionId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.interactionId)).size ===
        value.items.length &&
      value.items.every(
        (item) =>
          item.projectId === value.projectId &&
          item.sessionId === value.sessionId,
      ) &&
      (value.nextCursor === undefined || value.items.length > 0),
  ),
  bounded,
);
export const interactionShowResultEffectSchema = Schema.Struct({
  interaction: interactionDetailEffectSchema,
  method: Schema.Literal("interaction.show"),
}).check(bounded);
export const interactionResultEffectSchema = Schema.Union([
  interactionCreateResultEffectSchema,
  interactionListResultEffectSchema,
  interactionShowResultEffectSchema,
  interactionRespondResultEffectSchema,
  interactionCancelResultEffectSchema,
]);
