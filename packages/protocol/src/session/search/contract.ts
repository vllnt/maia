import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  sessionSearchHitEffectSchema,
  sessionSearchParametersEffectSchema,
  sessionSearchResultEffectSchema,
} from "./effect-schema.js";

export const sessionSearchParametersSchema = makeEffectRuntimeSchema(
  sessionSearchParametersEffectSchema,
);

export type SessionSearchParameters = InferRuntimeSchema<
  typeof sessionSearchParametersSchema
>;

export const sessionSearchHitSchema = makeEffectRuntimeSchema(
  sessionSearchHitEffectSchema,
);

export type SessionSearchHit = InferRuntimeSchema<
  typeof sessionSearchHitSchema
>;

export const sessionSearchResultSchema = makeEffectRuntimeSchema(
  sessionSearchResultEffectSchema,
);

export type SessionSearchResult = InferRuntimeSchema<
  typeof sessionSearchResultSchema
>;
