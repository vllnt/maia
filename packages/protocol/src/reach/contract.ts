import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  reachConfirmParametersEffectSchema,
  reachConfirmResultEffectSchema,
  reachPreviewParametersEffectSchema,
  reachPreviewResultEffectSchema,
  reachShowResultEffectSchema,
} from "./effect-schema.js";

export const reachPreviewParametersSchema = makeEffectRuntimeSchema(
  reachPreviewParametersEffectSchema,
);
export type ReachPreviewParameters = InferRuntimeSchema<
  typeof reachPreviewParametersSchema
>;

export const reachPreviewResultSchema = makeEffectRuntimeSchema(
  reachPreviewResultEffectSchema,
);
export type ReachPreviewResult = InferRuntimeSchema<
  typeof reachPreviewResultSchema
>;

export const reachConfirmParametersSchema = makeEffectRuntimeSchema(
  reachConfirmParametersEffectSchema,
);
export type ReachConfirmParameters = InferRuntimeSchema<
  typeof reachConfirmParametersSchema
>;

export const reachConfirmResultSchema = makeEffectRuntimeSchema(
  reachConfirmResultEffectSchema,
);
export type ReachConfirmResult = InferRuntimeSchema<
  typeof reachConfirmResultSchema
>;

export const reachShowResultSchema = makeEffectRuntimeSchema(
  reachShowResultEffectSchema,
);
export type ReachShowResult = InferRuntimeSchema<typeof reachShowResultSchema>;
