import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  botConfirmationRequiredEffectSchema,
  principalConfirmParametersEffectSchema,
  principalConfirmResultEffectSchema,
  principalPreviewParametersEffectSchema,
  principalPreviewResultEffectSchema,
  principalShowResultEffectSchema,
} from "./effect-schema.js";

export const principalPreviewParametersSchema = makeEffectRuntimeSchema(
  principalPreviewParametersEffectSchema,
);
export type PrincipalPreviewParameters = InferRuntimeSchema<
  typeof principalPreviewParametersSchema
>;

export const principalPreviewResultSchema = makeEffectRuntimeSchema(
  principalPreviewResultEffectSchema,
);
export type PrincipalPreviewResult = InferRuntimeSchema<
  typeof principalPreviewResultSchema
>;

export const principalConfirmParametersSchema = makeEffectRuntimeSchema(
  principalConfirmParametersEffectSchema,
);
export type PrincipalConfirmParameters = InferRuntimeSchema<
  typeof principalConfirmParametersSchema
>;

export const principalConfirmResultSchema = makeEffectRuntimeSchema(
  principalConfirmResultEffectSchema,
);
export type PrincipalConfirmResult = InferRuntimeSchema<
  typeof principalConfirmResultSchema
>;

export const principalShowResultSchema = makeEffectRuntimeSchema(
  principalShowResultEffectSchema,
);
export type PrincipalShowResult = InferRuntimeSchema<
  typeof principalShowResultSchema
>;

/** The role of a bot: what its tools list. */
export type BotRole = PrincipalConfirmResult["role"];

export const botConfirmationRequiredSchema = makeEffectRuntimeSchema(
  botConfirmationRequiredEffectSchema,
);
export type BotConfirmationRequired = InferRuntimeSchema<
  typeof botConfirmationRequiredSchema
>;
