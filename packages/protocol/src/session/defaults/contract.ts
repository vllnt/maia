import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  sessionDefaultsShowParametersEffectSchema,
  sessionDefaultsShowResultEffectSchema,
} from "./effect-schema.js";

export const sessionDefaultsShowParametersSchema = makeEffectRuntimeSchema(
  sessionDefaultsShowParametersEffectSchema,
);

export type SessionDefaultsShowParameters = InferRuntimeSchema<
  typeof sessionDefaultsShowParametersSchema
>;

export const sessionDefaultsShowResultSchema = makeEffectRuntimeSchema(
  sessionDefaultsShowResultEffectSchema,
);

export type SessionDefaultsShowResult = InferRuntimeSchema<
  typeof sessionDefaultsShowResultSchema
>;
