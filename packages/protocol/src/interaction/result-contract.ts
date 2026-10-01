import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  interactionDetailEffectSchema,
  interactionProjectionEffectSchema,
} from "./projection-effect-schema.js";
import {
  interactionCancelResultEffectSchema,
  interactionCreateResultEffectSchema,
  interactionListResultEffectSchema,
  interactionRespondResultEffectSchema,
  interactionShowResultEffectSchema,
  MAX_INTERACTION_RESULT_BYTES as maximumResultBytes,
} from "./result-effect-schema.js";

export const interactionSchema = makeEffectRuntimeSchema(
  interactionProjectionEffectSchema,
);

export type Interaction = InferRuntimeSchema<typeof interactionSchema>;

export const interactionDetailSchema = makeEffectRuntimeSchema(
  interactionDetailEffectSchema,
);

export type InteractionDetail = InferRuntimeSchema<
  typeof interactionDetailSchema
>;

export const interactionCreateResultSchema = makeEffectRuntimeSchema(
  interactionCreateResultEffectSchema,
);

export type InteractionCreateResult = InferRuntimeSchema<
  typeof interactionCreateResultSchema
>;

export const interactionListResultSchema = makeEffectRuntimeSchema(
  interactionListResultEffectSchema,
);

export type InteractionListResult = InferRuntimeSchema<
  typeof interactionListResultSchema
>;

export const interactionShowResultSchema = makeEffectRuntimeSchema(
  interactionShowResultEffectSchema,
);

export type InteractionShowResult = InferRuntimeSchema<
  typeof interactionShowResultSchema
>;

export const interactionRespondResultSchema = makeEffectRuntimeSchema(
  interactionRespondResultEffectSchema,
);

export type InteractionRespondResult = InferRuntimeSchema<
  typeof interactionRespondResultSchema
>;

export const interactionCancelResultSchema = makeEffectRuntimeSchema(
  interactionCancelResultEffectSchema,
);

export type InteractionCancelResult = InferRuntimeSchema<
  typeof interactionCancelResultSchema
>;

// Keep public declarations independent of the private Effect schema module.
export const MAX_INTERACTION_RESULT_BYTES: number = maximumResultBytes;
