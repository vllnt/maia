import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  metaToolAskInputEffectSchema,
  metaToolAskResultEffectSchema,
  metaToolCallResultEffectSchema,
  metaToolDescribeInputEffectSchema,
  metaToolDescribeResultEffectSchema,
  metaToolGrantEffectSchema,
  metaToolInvocationEffectSchema,
  metaToolPreviewResultEffectSchema,
  metaToolSearchInputEffectSchema,
  metaToolSearchResultEffectSchema,
  metaToolWaitInputEffectSchema,
  metaToolWaitResultEffectSchema,
} from "./effect-schema.js";

export const metaToolGrantSchema = makeEffectRuntimeSchema(
  metaToolGrantEffectSchema,
);
export type MetaToolGrant = InferRuntimeSchema<typeof metaToolGrantSchema>;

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
export type MetaToolSearchEntry = MetaToolSearchResult["matches"][number];

export const metaToolDescribeInputSchema = makeEffectRuntimeSchema(
  metaToolDescribeInputEffectSchema,
);
export const metaToolDescribeResultSchema = makeEffectRuntimeSchema(
  metaToolDescribeResultEffectSchema,
);
export type MetaToolDescribeResult = InferRuntimeSchema<
  typeof metaToolDescribeResultSchema
>;
export type MetaToolDescription = Omit<
  Extract<MetaToolDescribeResult, { readonly outcome: "described" }>,
  "outcome" | "tool"
>;

/** What `preview` and `call` take. */
export const metaToolInvocationSchema = makeEffectRuntimeSchema(
  metaToolInvocationEffectSchema,
);
export type MetaToolInvocation = InferRuntimeSchema<
  typeof metaToolInvocationSchema
>;
export const metaToolPreviewResultSchema = makeEffectRuntimeSchema(
  metaToolPreviewResultEffectSchema,
);
export type MetaToolPreviewResult = InferRuntimeSchema<
  typeof metaToolPreviewResultSchema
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
