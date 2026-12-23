import { randomBytes } from "node:crypto";

import {
  MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
  type VoiceOrchestratorContextShowResult,
  type VoiceOrchestratorToolCall,
  type VoiceOrchestratorToolCallResult,
  type VoiceOrchestratorToolResult,
  voiceOrchestratorToolResultSchema,
} from "@maiaos/protocol/voice-orchestrator";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { sha256 } from "./context.js";
import {
  type CallStateInput,
  LOCAL_USER_ACTOR_ID,
  MAX_ACTIVE_VOICE_CONTEXTS,
  type RejectionCode,
  type ToolExecutionInput,
  utf8,
  type VoiceOrchestratorDatabase,
  type VoiceOrchestratorState,
} from "./state.js";

export const boundedModelResult = (
  result: VoiceOrchestratorToolResult,
): VoiceOrchestratorToolResult => {
  const parsed = voiceOrchestratorToolResultSchema.parse(result);
  if (
    utf8.encode(JSON.stringify(parsed)).byteLength >
    MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES
  )
    throw makeNodeRuntimeError(
      "internal_error",
      "The voice orchestrator model result exceeded its protocol bound.",
    );
  return parsed;
};

export const rejectionMessage = (code: RejectionCode): string => {
  switch (code) {
    case "bridge_unavailable":
      return "The Maia Node voice action is unavailable.";
    case "call_conflict":
      return "This tool call identifier is bound to different input.";
    case "capacity_exceeded":
      return "The Maia Node voice action is temporarily saturated.";
    case "invalid_input":
      return "The Maia voice action or its bounded input is invalid.";
    case "scope_stale":
      return "The authoritative Workspace changed before this voice action.";
  }
};

export const actionFromUnknown = (
  call: unknown,
): "ask" | "status" | "unknown" => {
  if (call === null || typeof call !== "object") return "unknown";
  const arguments_: unknown = Reflect.get(call, "args");
  if (arguments_ === null || typeof arguments_ !== "object") return "unknown";
  const action: unknown = Reflect.get(arguments_, "action");
  return action === "ask" || action === "status" ? action : "unknown";
};

const commandIdForCall = (scopeId: string, toolCallId: string): string =>
  `voice_call_${sha256(`${scopeId}\0${toolCallId}`).slice(0, 48)}`;

export const makePreviewProof = Effect.try({
  catch: () =>
    makeNodeRuntimeError(
      "storage_failed",
      "The voice orchestrator preview proof could not be generated.",
    ),
  try: () => randomBytes(32).toString("base64url"),
});

export const requestAskPreview = Effect.fn(
  "VoiceOrchestrator.requestAskPreview",
)(function* (
  input: ToolExecutionInput & {
    readonly call: VoiceOrchestratorToolCall & {
      readonly args: { readonly action: "ask"; readonly utterance: string };
    };
  },
) {
  const proof = yield* makePreviewProof;
  return yield* input.dependencies.database.previewVoicePiRelay({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: {
      body: input.call.args.utterance,
      commandId: commandIdForCall(
        input.context.scope.id,
        input.call.toolCallId,
      ),
      expectedContextRevision: input.context.scope.contextRevision,
      expectedWorkspaceRevision: input.context.scope.workspaceRevision,
      workspaceId: input.context.scope.workspaceId,
    },
    proof,
  });
});

export const addContext = (
  state: VoiceOrchestratorState,
  context: VoiceOrchestratorContextShowResult,
): VoiceOrchestratorState => {
  const entries = [...state.contexts.entries()].slice(
    Math.max(0, state.contexts.size - MAX_ACTIVE_VOICE_CONTEXTS + 1),
  );
  const contexts = new Map(entries);
  contexts.set(context.scope.id, {
    calls: new Map(),
    context,
  });
  return { contexts };
};

export const contextIsCurrent = Effect.fn("VoiceOrchestrator.contextIsCurrent")(
  function* (
    database: VoiceOrchestratorDatabase,
    context: VoiceOrchestratorContextShowResult,
  ) {
    const active = yield* database.showActiveWorkspaceContext();
    return (
      active.workspace.id === context.scope.workspaceId &&
      active.workspace.revision === context.scope.workspaceRevision &&
      active.context.contextRevision === context.scope.contextRevision
    );
  },
);

export const cacheCall = (
  input: CallStateInput,
  result: VoiceOrchestratorToolCallResult,
): VoiceOrchestratorState => {
  const calls = new Map(input.active.calls);
  calls.set(input.call.toolCallId, {
    fingerprint: input.fingerprint,
    kind: "legacy",
    result,
  });
  const contexts = new Map(input.state.contexts);
  contexts.set(result.scopeId, { ...input.active, calls });
  return { contexts };
};

export const runtimeRejectionCode = (
  error: NodeRuntimeError,
): RejectionCode => {
  if (error.code === "storage_conflict") return "call_conflict";
  if (error.code === "saturated") return "capacity_exceeded";
  return "bridge_unavailable";
};
