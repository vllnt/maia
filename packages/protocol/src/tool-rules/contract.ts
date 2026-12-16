import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  projectToolRulesShowParametersEffectSchema,
  projectToolRulesShowResultEffectSchema,
  toolRuleEffectSchema,
  toolRulesFileEffectSchema,
} from "./effect-schema.js";

export const toolRuleSchema = makeEffectRuntimeSchema(toolRuleEffectSchema);
/** One allow, ask or deny rule for a command or a file change. */
export type ToolRule = InferRuntimeSchema<typeof toolRuleSchema>;

export const toolRulesFileSchema = makeEffectRuntimeSchema(
  toolRulesFileEffectSchema,
);
export type ToolRulesFile = InferRuntimeSchema<typeof toolRulesFileSchema>;

export const projectToolRulesShowParametersSchema = makeEffectRuntimeSchema(
  projectToolRulesShowParametersEffectSchema,
);
export type ProjectToolRulesShowParameters = InferRuntimeSchema<
  typeof projectToolRulesShowParametersSchema
>;

export const projectToolRulesShowResultSchema = makeEffectRuntimeSchema(
  projectToolRulesShowResultEffectSchema,
);
export type ProjectToolRulesShowResult = InferRuntimeSchema<
  typeof projectToolRulesShowResultSchema
>;
