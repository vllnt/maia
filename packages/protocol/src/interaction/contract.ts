import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  interactionAnswerEffectSchema,
  interactionCancelParametersEffectSchema,
  interactionCreateParametersEffectSchema,
  interactionListParametersEffectSchema,
  interactionRespondParametersEffectSchema,
  interactionShowParametersEffectSchema,
} from "./request-effect-schema.js";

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
