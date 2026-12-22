import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import * as effectSchemas from "./effect-schema.js";

export const invocationContextShowParametersSchema = makeEffectRuntimeSchema(
  effectSchemas.invocationContextShowParametersEffectSchema,
);
export type InvocationContextShowParameters = InferRuntimeSchema<
  typeof invocationContextShowParametersSchema
>;

export const invocationContextShowResultSchema = makeEffectRuntimeSchema(
  effectSchemas.invocationContextShowResultEffectSchema,
);
export type InvocationContextShowResult = InferRuntimeSchema<
  typeof invocationContextShowResultSchema
>;

export type InvocationContextResult = InvocationContextShowResult;

export * from "./policy/index.js";
export * from "./policy/index.js";
