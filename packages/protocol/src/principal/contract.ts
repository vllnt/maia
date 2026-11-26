import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";
import type { SessionGrant } from "../session/index.js";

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

/**
 * The most a Session a bot proposes may hold beyond the Maia sandbox, by role
 * (B4, D-180): no role grants host authority or a permission mode. The Node
 * refuses a proposal that asks for more before any person sees it.
 */
export const BOT_ROLE_SESSION_GRANTS: Readonly<Record<BotRole, SessionGrant>> =
  {
    operator: { hostAuthority: false },
    reader: { hostAuthority: false },
  };
