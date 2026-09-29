import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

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
  voiceManagedTurnConfirmParametersEffectSchema,
  voiceManagedTurnPreviewParametersEffectSchema,
  voiceManagedTurnPreviewResultEffectSchema,
} from "./managed-turn-effect-schema.js";
import {
  VOICE_ORCHESTRATOR_TOOL_DESCRIPTION,
  VOICE_ORCHESTRATOR_TOOL_NAME,
} from "./policy.js";

export { VOICE_MANAGED_TURN_SCHEMA_VERSION } from "./version.js";
export const voiceManagedTurnPreviewParametersSchema = makeEffectRuntimeSchema(
  voiceManagedTurnPreviewParametersEffectSchema,
);
export type VoiceManagedTurnPreviewParameters = InferRuntimeSchema<
  typeof voiceManagedTurnPreviewParametersSchema
>;
export const voiceManagedTurnConfirmParametersSchema = makeEffectRuntimeSchema(
  voiceManagedTurnConfirmParametersEffectSchema,
);
export type VoiceManagedTurnConfirmParameters = InferRuntimeSchema<
  typeof voiceManagedTurnConfirmParametersSchema
>;
export const voiceManagedTurnPreviewResultSchema = makeEffectRuntimeSchema(
  voiceManagedTurnPreviewResultEffectSchema,
);
export type VoiceManagedTurnPreviewResult = InferRuntimeSchema<
  typeof voiceManagedTurnPreviewResultSchema
>;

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

export {
  VOICE_ORCHESTRATOR_REVIEWED_SKILL,
  VOICE_ORCHESTRATOR_REVIEWED_SKILL_PROJECTION,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SCHEMA,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_VERSION,
} from "./orchestrator-system-prompt.js";
export {
  MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES,
  MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES,
  MAX_VOICE_ORCHESTRATOR_TOOL_CALLS,
  MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
  MAX_VOICE_ORCHESTRATOR_TOOL_REQUEST_BYTES,
  MAX_VOICE_PI_RELAY_BODY_BYTES,
  VOICE_ORCHESTRATOR_ASK_AUTHORITY,
  VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
  VOICE_ORCHESTRATOR_TOOL_DESCRIPTION,
  VOICE_ORCHESTRATOR_TOOL_NAME,
  VOICE_PI_RELAY_PROOF_TTL_MS,
} from "./policy.js";
export {
  type VoicePiRelayParameters,
  voicePiRelayParametersSchema,
  type VoicePiRelayPreviewParameters,
  voicePiRelayPreviewParametersSchema,
  type VoicePiRelayPreviewResult,
  voicePiRelayPreviewResultSchema,
  type VoicePiRelayReconcileParameters,
  voicePiRelayReconcileParametersSchema,
  type VoicePiRelayReconcileResult,
  voicePiRelayReconcileResultSchema,
  type VoicePiRelayResult,
  voicePiRelayResultSchema,
} from "./relay-contract.js";
export {
  VOICE_ORCHESTRATOR_CONTEXT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_TOOL_RESULT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_TOOL_SCHEMA_VERSION,
  VOICE_SCHEMA_VERSION,
} from "./version.js";
