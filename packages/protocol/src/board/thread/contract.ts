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

const make = makeEffectRuntimeSchema;

export const boardThreadSummarySchema = make(boardThreadSummaryEffectSchema);
export type BoardThreadSummary = InferRuntimeSchema<
  typeof boardThreadSummarySchema
>;
export const boardMessagePostParametersSchema = make(
  boardMessagePostParametersEffectSchema,
);
export type BoardMessagePostParameters = InferRuntimeSchema<
  typeof boardMessagePostParametersSchema
>;
export const boardMessageReplyParametersSchema = make(
  boardMessageReplyParametersEffectSchema,
);
export type BoardMessageReplyParameters = InferRuntimeSchema<
  typeof boardMessageReplyParametersSchema
>;
export const boardPathReadParametersSchema = make(
  boardPathReadParametersEffectSchema,
);
export type BoardPathReadParameters = InferRuntimeSchema<
  typeof boardPathReadParametersSchema
>;
export const boardThreadShowParametersSchema = make(
  boardThreadShowParametersEffectSchema,
);
export type BoardThreadShowParameters = InferRuntimeSchema<
  typeof boardThreadShowParametersSchema
>;
export const boardMessagePostResultSchema = make(
  boardMessagePostResultEffectSchema,
);
export type BoardMessagePostResult = InferRuntimeSchema<
  typeof boardMessagePostResultSchema
>;
export const boardMessageReplyResultSchema = make(
  boardMessageReplyResultEffectSchema,
);
export type BoardMessageReplyResult = InferRuntimeSchema<
  typeof boardMessageReplyResultSchema
>;
export const boardPathReadResultSchema = make(boardPathReadResultEffectSchema);
export type BoardPathReadResult = InferRuntimeSchema<
  typeof boardPathReadResultSchema
>;
export const boardThreadShowResultSchema = make(
  boardThreadShowResultEffectSchema,
);
export type BoardThreadShowResult = InferRuntimeSchema<
  typeof boardThreadShowResultSchema
>;
export const BOARD_THREAD_AGGREGATE_TYPE: "board_thread" = threadAggregateType;
export const MAX_BOARD_THREAD_PAGE_SIZE: number = maximumThreadPageSize;
