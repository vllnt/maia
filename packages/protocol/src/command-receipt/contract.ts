import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  commandReceiptEffectSchema,
  receiptGetParametersEffectSchema,
  receiptGetResultEffectSchema,
  receiptListCursorEffectSchema,
  receiptListItemEffectSchema,
  receiptListParametersEffectSchema,
  receiptListResultEffectSchema,
} from "./effect-schema.js";

export const commandReceiptSchema = makeEffectRuntimeSchema(
  commandReceiptEffectSchema,
);
export type CommandReceipt = InferRuntimeSchema<typeof commandReceiptSchema>;

export const receiptGetParametersSchema = makeEffectRuntimeSchema(
  receiptGetParametersEffectSchema,
);
export type ReceiptGetParameters = InferRuntimeSchema<
  typeof receiptGetParametersSchema
>;

export const receiptGetResultSchema = makeEffectRuntimeSchema(
  receiptGetResultEffectSchema,
);
export type ReceiptGetResult = InferRuntimeSchema<
  typeof receiptGetResultSchema
>;

export const receiptListCursorSchema = makeEffectRuntimeSchema(
  receiptListCursorEffectSchema,
);
export type ReceiptListCursor = InferRuntimeSchema<
  typeof receiptListCursorSchema
>;

export const receiptListParametersSchema = makeEffectRuntimeSchema(
  receiptListParametersEffectSchema,
);
export type ReceiptListParameters = InferRuntimeSchema<
  typeof receiptListParametersSchema
>;

export const receiptListItemSchema = makeEffectRuntimeSchema(
  receiptListItemEffectSchema,
);
export type ReceiptListItem = InferRuntimeSchema<typeof receiptListItemSchema>;

export const receiptListResultSchema = makeEffectRuntimeSchema(
  receiptListResultEffectSchema,
);
export type ReceiptListResult = InferRuntimeSchema<
  typeof receiptListResultSchema
>;

export {
  DEFAULT_RECEIPT_LIST_PAGE_SIZE,
  MAX_RECEIPT_LIST_PAGE_SIZE,
  MAX_RECEIPT_LIST_RESULT_BYTES,
} from "./policy.js";
export { COMMAND_RECEIPT_SCHEMA_VERSION } from "./version.js";
