import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  sourceControlStatusParametersEffectSchema,
  sourceControlStatusResultEffectSchema,
} from "./effect-schema.js";

export const sourceControlStatusParametersSchema = makeEffectRuntimeSchema(
  sourceControlStatusParametersEffectSchema,
);
export type SourceControlStatusParameters = InferRuntimeSchema<
  typeof sourceControlStatusParametersSchema
>;

export const sourceControlStatusResultSchema = makeEffectRuntimeSchema(
  sourceControlStatusResultEffectSchema,
);
export type SourceControlStatusResult = InferRuntimeSchema<
  typeof sourceControlStatusResultSchema
>;

/** One provider in a status answer: supported with its state, or named as not supported yet. */
export type SourceControlProvider =
  SourceControlStatusResult["providers"][number];
/** Where a supported provider stands on this Node. */
export type SourceControlState = Extract<
  SourceControlProvider,
  { readonly support: "supported" }
>["state"];
