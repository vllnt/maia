import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";

import {
  approvalEffectSchema,
  MAX_APPROVAL_PAGE_SIZE,
} from "./request-effect-schema.js";

export const APPROVAL_AGGREGATE_TYPE = "approval";

export const approvalListResultEffectSchema = Schema.Struct({
  items: Schema.Array(approvalEffectSchema).check(
    Schema.isMaxLength(MAX_APPROVAL_PAGE_SIZE),
  ),
  method: Schema.Literal("approval.list"),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.approvalId)).size ===
      value.items.length,
    { expected: "unique approvals" },
  ),
);
export const approvalShowResultEffectSchema = Schema.Struct({
  approval: approvalEffectSchema,
  method: Schema.Literal("approval.show"),
});
export const approvalRespondResultEffectSchema = Schema.Struct({
  approval: approvalEffectSchema,
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("approval.respond"),
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.approval.status !== "pending" &&
      value.approval.resolution?.actorId === value.receipt.actorId &&
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === APPROVAL_AGGREGATE_TYPE &&
      value.receipt.target.id === value.approval.approvalId &&
      value.receipt.aggregateRevision === value.approval.revision,
    { expected: "a resolved approval bound to its receipt" },
  ),
);

export const approvalResultEffectSchema = Schema.Union([
  approvalListResultEffectSchema,
  approvalRespondResultEffectSchema,
  approvalShowResultEffectSchema,
]);
