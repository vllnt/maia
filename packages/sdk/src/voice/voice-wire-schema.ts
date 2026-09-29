import {
  voiceOrchestratorContextShowParametersSchema,
  voiceOrchestratorContextShowResultSchema,
  voiceOrchestratorToolCallParametersSchema,
  voiceOrchestratorToolCallResultSchema,
  voiceOrchestratorToolCallSchema,
} from "@maiaos/protocol/voice-orchestrator";
import {
  voicePiRelayParametersSchema,
  voicePiRelayPreviewParametersSchema,
  voicePiRelayPreviewResultSchema,
  voicePiRelayReconcileParametersSchema,
  voicePiRelayReconcileResultSchema,
  voicePiRelayResultSchema,
} from "@maiaos/protocol/voice-pi-relay";

export const voiceWire = {
  orchestratorContextParameters:
    voiceOrchestratorContextShowParametersSchema.parse,
  orchestratorContextResult: voiceOrchestratorContextShowResultSchema.parse,
  orchestratorToolParameters: voiceOrchestratorToolCallParametersSchema.parse,
  orchestratorToolResult: voiceOrchestratorToolCallResultSchema.parse,
  previewParameters: voicePiRelayPreviewParametersSchema.parse,
  previewResult: voicePiRelayPreviewResultSchema.parse,
  reconcileParameters: voicePiRelayReconcileParametersSchema.parse,
  reconcileResult: voicePiRelayReconcileResultSchema.parse,
  relayParameters: voicePiRelayParametersSchema.parse,
  relayResult: voicePiRelayResultSchema.parse,
  toolCall: voiceOrchestratorToolCallSchema.parse,
} as const;
