import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  sessionToolsShowParametersEffectSchema,
  sessionToolsShowResultEffectSchema,
} from "./effect-schema.js";

export const sessionToolsShowParametersSchema = makeEffectRuntimeSchema(
  sessionToolsShowParametersEffectSchema,
);
export type SessionToolsShowParameters = InferRuntimeSchema<
  typeof sessionToolsShowParametersSchema
>;

export const sessionToolsShowResultSchema = makeEffectRuntimeSchema(
  sessionToolsShowResultEffectSchema,
);
export type SessionToolsShowResult = InferRuntimeSchema<
  typeof sessionToolsShowResultSchema
>;
