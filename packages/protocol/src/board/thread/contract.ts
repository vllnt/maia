import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  BOARD_THREAD_AGGREGATE_TYPE as threadAggregateType,
  boardMessagePostParametersEffectSchema,
  boardMessagePostResultEffectSchema,
  boardMessageReplyParametersEffectSchema,
  boardMessageReplyResultEffectSchema,
  boardPathReadParametersEffectSchema,
  boardPathReadResultEffectSchema,
  boardThreadShowParametersEffectSchema,
  boardThreadShowResultEffectSchema,
  boardThreadSummaryEffectSchema,
  MAX_BOARD_THREAD_PAGE_SIZE as maximumThreadPageSize,
} from "./effect-schema.js";

export const boardThreadSummarySchema = makeEffectRuntimeSchema(
  boardThreadSummaryEffectSchema,
);
export type BoardThreadSummary = InferRuntimeSchema<
  typeof boardThreadSummarySchema
>;
export const boardMessagePostParametersSchema = makeEffectRuntimeSchema(
  boardMessagePostParametersEffectSchema,
);
export type BoardMessagePostParameters = InferRuntimeSchema<
  typeof boardMessagePostParametersSchema
>;
export const boardMessageReplyParametersSchema = makeEffectRuntimeSchema(
  boardMessageReplyParametersEffectSchema,
);
export type BoardMessageReplyParameters = InferRuntimeSchema<
  typeof boardMessageReplyParametersSchema
>;
export const boardPathReadParametersSchema = makeEffectRuntimeSchema(
  boardPathReadParametersEffectSchema,
);
export type BoardPathReadParameters = InferRuntimeSchema<
  typeof boardPathReadParametersSchema
>;
export const boardThreadShowParametersSchema = makeEffectRuntimeSchema(
  boardThreadShowParametersEffectSchema,
);
export type BoardThreadShowParameters = InferRuntimeSchema<
  typeof boardThreadShowParametersSchema
>;
export const boardMessagePostResultSchema = makeEffectRuntimeSchema(
  boardMessagePostResultEffectSchema,
);
export type BoardMessagePostResult = InferRuntimeSchema<
  typeof boardMessagePostResultSchema
>;
export const boardMessageReplyResultSchema = makeEffectRuntimeSchema(
  boardMessageReplyResultEffectSchema,
);
export type BoardMessageReplyResult = InferRuntimeSchema<
  typeof boardMessageReplyResultSchema
>;
export const boardPathReadResultSchema = makeEffectRuntimeSchema(
  boardPathReadResultEffectSchema,
);
export type BoardPathReadResult = InferRuntimeSchema<
  typeof boardPathReadResultSchema
>;
export const boardThreadShowResultSchema = makeEffectRuntimeSchema(
  boardThreadShowResultEffectSchema,
);
export type BoardThreadShowResult = InferRuntimeSchema<
  typeof boardThreadShowResultSchema
>;
export const BOARD_THREAD_AGGREGATE_TYPE: "board_thread" = threadAggregateType;
export const MAX_BOARD_THREAD_PAGE_SIZE: number = maximumThreadPageSize;
