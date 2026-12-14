import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  metaToolAskInputEffectSchema,
  metaToolAskResultEffectSchema,
  metaToolCallInputEffectSchema,
  metaToolCallResultEffectSchema,
  metaToolDescribeInputEffectSchema,
  metaToolDescribeResultEffectSchema,
  metaToolDescriptionEffectSchema,
  metaToolGrantEffectSchema,
  metaToolPreviewInputEffectSchema,
  metaToolPreviewResultEffectSchema,
  metaToolSearchEntryEffectSchema,
  metaToolSearchInputEffectSchema,
  metaToolSearchResultEffectSchema,
  metaToolWaitInputEffectSchema,
  metaToolWaitResultEffectSchema,
  metaToolWaitTargetEffectSchema,
} from "./effect-schema.js";

export const metaToolGrantSchema = makeEffectRuntimeSchema(
  metaToolGrantEffectSchema,
);
export type MetaToolGrant = InferRuntimeSchema<typeof metaToolGrantSchema>;

export const metaToolSearchEntrySchema = makeEffectRuntimeSchema(
  metaToolSearchEntryEffectSchema,
);
export type MetaToolSearchEntry = InferRuntimeSchema<
  typeof metaToolSearchEntrySchema
>;

export const metaToolDescriptionSchema = makeEffectRuntimeSchema(
  metaToolDescriptionEffectSchema,
);
export type MetaToolDescription = InferRuntimeSchema<
  typeof metaToolDescriptionSchema
>;

export const metaToolWaitTargetSchema = makeEffectRuntimeSchema(
  metaToolWaitTargetEffectSchema,
);
export type MetaToolWaitTarget = InferRuntimeSchema<
  typeof metaToolWaitTargetSchema
>;

export const metaToolSearchInputSchema = makeEffectRuntimeSchema(
  metaToolSearchInputEffectSchema,
);
export type MetaToolSearchInput = InferRuntimeSchema<
  typeof metaToolSearchInputSchema
>;
export const metaToolSearchResultSchema = makeEffectRuntimeSchema(
  metaToolSearchResultEffectSchema,
);
export type MetaToolSearchResult = InferRuntimeSchema<
  typeof metaToolSearchResultSchema
>;

export const metaToolDescribeInputSchema = makeEffectRuntimeSchema(
  metaToolDescribeInputEffectSchema,
);
export type MetaToolDescribeInput = InferRuntimeSchema<
  typeof metaToolDescribeInputSchema
>;
export const metaToolDescribeResultSchema = makeEffectRuntimeSchema(
  metaToolDescribeResultEffectSchema,
);
export type MetaToolDescribeResult = InferRuntimeSchema<
  typeof metaToolDescribeResultSchema
>;

export const metaToolPreviewInputSchema = makeEffectRuntimeSchema(
  metaToolPreviewInputEffectSchema,
);
export type MetaToolPreviewInput = InferRuntimeSchema<
  typeof metaToolPreviewInputSchema
>;
export const metaToolPreviewResultSchema = makeEffectRuntimeSchema(
  metaToolPreviewResultEffectSchema,
);
export type MetaToolPreviewResult = InferRuntimeSchema<
  typeof metaToolPreviewResultSchema
>;

export const metaToolCallInputSchema = makeEffectRuntimeSchema(
  metaToolCallInputEffectSchema,
);
export type MetaToolCallInput = InferRuntimeSchema<
  typeof metaToolCallInputSchema
>;
export const metaToolCallResultSchema = makeEffectRuntimeSchema(
  metaToolCallResultEffectSchema,
);
export type MetaToolCallResult = InferRuntimeSchema<
  typeof metaToolCallResultSchema
>;

export const metaToolWaitInputSchema = makeEffectRuntimeSchema(
  metaToolWaitInputEffectSchema,
);
export type MetaToolWaitInput = InferRuntimeSchema<
  typeof metaToolWaitInputSchema
>;
export const metaToolWaitResultSchema = makeEffectRuntimeSchema(
  metaToolWaitResultEffectSchema,
);
export type MetaToolWaitResult = InferRuntimeSchema<
  typeof metaToolWaitResultSchema
>;

export const metaToolAskInputSchema = makeEffectRuntimeSchema(
  metaToolAskInputEffectSchema,
);
export type MetaToolAskInput = InferRuntimeSchema<
  typeof metaToolAskInputSchema
>;
export const metaToolAskResultSchema = makeEffectRuntimeSchema(
  metaToolAskResultEffectSchema,
);
export type MetaToolAskResult = InferRuntimeSchema<
  typeof metaToolAskResultSchema
>;
