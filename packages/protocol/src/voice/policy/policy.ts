export const MAX_VOICE_PI_RELAY_BODY_BYTES = 4 * 1024;
export const MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES = 24 * 1024;
export const MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES = 256;
export const MAX_VOICE_ORCHESTRATOR_TOOL_CALLS = 16;
export const MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES = 4 * 1024;
export const MAX_VOICE_ORCHESTRATOR_TOOL_REQUEST_BYTES = 8 * 1024;
export const VOICE_ORCHESTRATOR_TOOL_NAME = "maia";
export const VOICE_ORCHESTRATOR_TOOL_DESCRIPTION =
  "Route one bounded Maia voice action through the authoritative Maia Node. ask prepares an exact Pi message for trusted on-screen confirmation; status reads one current bounded Node snapshot.";
export const VOICE_PI_RELAY_PROOF_TTL_MS = 30_000;

// This is the complete model-callable profile. Relay and reconciliation remain
// trusted-client operations rather than model actions.
export const VOICE_ORCHESTRATOR_OPERATION_BINDINGS = [
  ["ask", "voice.orchestrator.tool.call", "callVoiceOrchestratorTool", false],
  [
    "status",
    "voice.orchestrator.tool.call",
    "callVoiceOrchestratorTool",
    false,
  ],
] as const;

export const VOICE_ORCHESTRATOR_ASK_AUTHORITY = {
  applyMethod: "voice.pi.relay",
  confirmation: "trusted-client-required",
  effectClass: "external-uncertain",
  reconcileMethod: "voice.pi.relay.reconcile",
  releaseQualified: false,
} as const;
