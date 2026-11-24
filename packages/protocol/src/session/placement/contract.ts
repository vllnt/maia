import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  sessionPlacementShowParametersEffectSchema,
  sessionPlacementShowResultEffectSchema,
} from "./effect-schema.js";

export const sessionPlacementShowParametersSchema = makeEffectRuntimeSchema(
  sessionPlacementShowParametersEffectSchema,
);

export type SessionPlacementShowParameters = InferRuntimeSchema<
  typeof sessionPlacementShowParametersSchema
>;

export const sessionPlacementShowResultSchema = makeEffectRuntimeSchema(
  sessionPlacementShowResultEffectSchema,
);

export type SessionPlacementShowResult = InferRuntimeSchema<
  typeof sessionPlacementShowResultSchema
>;
