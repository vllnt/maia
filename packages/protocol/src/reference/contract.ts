import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  referenceResolveParametersEffectSchema,
  referenceResolveResultEffectSchema,
} from "./effect-schema.js";

export const referenceResolveParametersSchema = makeEffectRuntimeSchema(
  referenceResolveParametersEffectSchema,
);
export type ReferenceResolveParameters = InferRuntimeSchema<
  typeof referenceResolveParametersSchema
>;

export const referenceResolveResultSchema = makeEffectRuntimeSchema(
  referenceResolveResultEffectSchema,
);
export type ReferenceResolveResult = InferRuntimeSchema<
  typeof referenceResolveResultSchema
>;
export type ReferenceKind = ReferenceResolveParameters["kind"];
