import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  interactionAnswerEffectSchema,
  interactionCancelParametersEffectSchema,
  interactionCreateParametersEffectSchema,
  interactionListParametersEffectSchema,
  interactionRespondParametersEffectSchema,
  interactionShowParametersEffectSchema,
} from "./effect-schema.js";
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

export const INTERACTION_EXPIRED_ERROR_CODE = "interaction_expired";

export const interactionCreateParametersSchema = makeEffectRuntimeSchema(
  interactionCreateParametersEffectSchema,
);
export type InteractionCreateParameters = InferRuntimeSchema<
  typeof interactionCreateParametersSchema
>;
export const interactionListParametersSchema = makeEffectRuntimeSchema(
  interactionListParametersEffectSchema,
);
export type InteractionListParameters = InferRuntimeSchema<
  typeof interactionListParametersSchema
>;
export const interactionShowParametersSchema = makeEffectRuntimeSchema(
  interactionShowParametersEffectSchema,
);
export type InteractionShowParameters = InferRuntimeSchema<
  typeof interactionShowParametersSchema
>;
export const interactionAnswerSchema = makeEffectRuntimeSchema(
  interactionAnswerEffectSchema,
);
export type InteractionAnswer = InferRuntimeSchema<
  typeof interactionAnswerSchema
>;
export const interactionRespondParametersSchema = makeEffectRuntimeSchema(
  interactionRespondParametersEffectSchema,
);
export type InteractionRespondParameters = InferRuntimeSchema<
  typeof interactionRespondParametersSchema
>;
export const interactionCancelParametersSchema = makeEffectRuntimeSchema(
  interactionCancelParametersEffectSchema,
);
export type InteractionCancelParameters = InferRuntimeSchema<
  typeof interactionCancelParametersSchema
>;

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
