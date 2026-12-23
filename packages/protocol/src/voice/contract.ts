import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  voiceOrchestratorContextShowParametersEffectSchema,
  voiceOrchestratorContextShowResultEffectSchema,
  voiceOrchestratorToolCallEffectSchema,
  voiceOrchestratorToolCallParametersEffectSchema,
  voiceOrchestratorToolCallResultEffectSchema,
  voiceOrchestratorToolDefinitionEffectSchema,
  voiceOrchestratorToolParametersEffectSchema,
  voiceOrchestratorToolParametersJsonSchemaEffect,
  voiceOrchestratorToolResultEffectSchema,
} from "./effect-schema.js";
import {
  VOICE_ORCHESTRATOR_TOOL_DESCRIPTION,
  VOICE_ORCHESTRATOR_TOOL_NAME,
} from "./policy/index.js";

export const voiceOrchestratorToolParametersSchema = makeEffectRuntimeSchema(
  voiceOrchestratorToolParametersEffectSchema,
);
export type VoiceOrchestratorToolParameters = InferRuntimeSchema<
  typeof voiceOrchestratorToolParametersSchema
>;

export const voiceOrchestratorToolCallSchema = makeEffectRuntimeSchema(
  voiceOrchestratorToolCallEffectSchema,
);
export type VoiceOrchestratorToolCall = InferRuntimeSchema<
  typeof voiceOrchestratorToolCallSchema
>;

export const voiceOrchestratorToolResultSchema = makeEffectRuntimeSchema(
  voiceOrchestratorToolResultEffectSchema,
);
export type VoiceOrchestratorToolResult = InferRuntimeSchema<
  typeof voiceOrchestratorToolResultSchema
>;

export const voiceOrchestratorToolDefinitionSchema = makeEffectRuntimeSchema(
  voiceOrchestratorToolDefinitionEffectSchema,
);
export type VoiceOrchestratorToolDefinition = InferRuntimeSchema<
  typeof voiceOrchestratorToolDefinitionSchema
>;

export const VOICE_ORCHESTRATOR_TOOL_DEFINITION = Object.freeze({
  description: VOICE_ORCHESTRATOR_TOOL_DESCRIPTION,
  name: VOICE_ORCHESTRATOR_TOOL_NAME,
  parameters: Object.freeze(voiceOrchestratorToolParametersJsonSchemaEffect),
  type: "function" as const,
}) satisfies VoiceOrchestratorToolDefinition;

export const VOICE_ORCHESTRATOR_TOOL_DEFINITIONS = Object.freeze([
  VOICE_ORCHESTRATOR_TOOL_DEFINITION,
] as const);

export const voiceOrchestratorContextShowParametersSchema =
  makeEffectRuntimeSchema(voiceOrchestratorContextShowParametersEffectSchema);
export type VoiceOrchestratorContextShowParameters = InferRuntimeSchema<
  typeof voiceOrchestratorContextShowParametersSchema
>;

export const voiceOrchestratorContextShowResultSchema = makeEffectRuntimeSchema(
  voiceOrchestratorContextShowResultEffectSchema,
);
export type VoiceOrchestratorContextShowResult = InferRuntimeSchema<
  typeof voiceOrchestratorContextShowResultSchema
>;

export const voiceOrchestratorToolCallParametersSchema =
  makeEffectRuntimeSchema(voiceOrchestratorToolCallParametersEffectSchema);
export type VoiceOrchestratorToolCallParameters = InferRuntimeSchema<
  typeof voiceOrchestratorToolCallParametersSchema
>;

export const voiceOrchestratorToolCallResultSchema = makeEffectRuntimeSchema(
  voiceOrchestratorToolCallResultEffectSchema,
);
export type VoiceOrchestratorToolCallResult = InferRuntimeSchema<
  typeof voiceOrchestratorToolCallResultSchema
>;
