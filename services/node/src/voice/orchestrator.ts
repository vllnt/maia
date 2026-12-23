import type { LocalNodeStatusResult } from "@maiaos/protocol";
import {
  MAX_VOICE_ORCHESTRATOR_TOOL_CALLS,
  VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
  type VoiceOrchestratorToolCall,
  type VoiceOrchestratorToolCallResult,
  voiceOrchestratorToolCallResultSchema,
  voiceOrchestratorToolCallSchema,
  type VoiceOrchestratorToolResult,
} from "@maiaos/protocol/voice-orchestrator";
import type { VoicePiRelayPreviewResult } from "@maiaos/protocol/voice-pi-relay";
import { Effect, SynchronizedRef } from "effect";

import {
  actionFromUnknown,
  type ActiveVoiceContext,
  addContext,
  boundedModelResult,
  cacheCall,
  type CallFromStateInput,
  type CallStateInput,
  contextIsCurrent,
  makeConfirmManagedTurn,
  makePrepareManagedTurn,
  projectOrchestratorContext,
  type RejectionCode,
  rejectionMessage,
  requestAskPreview,
  runtimeRejectionCode,
  sha256,
  type ToolExecutionInput,
  type VoiceOrchestratorDependencies,
  type VoiceOrchestratorService,
  type VoiceOrchestratorState,
} from "./orchestrator/index.js";
export {
  type ManagedTurnConfirmationParameters,
  type ManagedTurnParameters,
  type VoiceOrchestratorService,
} from "./orchestrator/index.js";

const nullValue = JSON.parse("null") as null;

const rejected = (
  action: "ask" | "status" | "unknown",
  code: RejectionCode,
): VoiceOrchestratorToolResult =>
  boundedModelResult({
    action,
    error: { code, message: rejectionMessage(code) },
    interaction: nullValue,
    receipt: nullValue,
    releaseQualified: false,
    schemaVersion: "maia.voice-tool-result/v1",
    status: "rejected",
  });

const statusModelResult = (
  status: LocalNodeStatusResult,
): VoiceOrchestratorToolResult =>
  boundedModelResult({
    action: "status",
    data: {
      lifecycle: status.lifecycle,
      method: "node.status",
      processResources: {
        activeTrees: status.processResources.activeTrees,
        admissionState: status.processResources.admission.state,
        cleanupUnknownTrees: status.processResources.cleanupUnknownTrees,
        nextStep: status.processResources.nextStep,
        pressure: status.processResources.pressure,
      },
      storageIntegrity: status.storage.integrity,
    },
    error: nullValue,
    interaction: nullValue,
    receipt: nullValue,
    releaseQualified: false,
    schemaVersion: "maia.voice-tool-result/v1",
    status: "ok",
  });

const confirmationModelResult = (
  preview: VoicePiRelayPreviewResult,
): VoiceOrchestratorToolResult =>
  boundedModelResult({
    action: "ask",
    error: nullValue,
    interaction: {
      applyMethod: "voice.pi.relay",
      kind: "confirmation-required",
      previewId: preview.commandId,
      requiresTrustedGesture: true,
    },
    receipt: nullValue,
    releaseQualified: false,
    schemaVersion: "maia.voice-tool-result/v1",
    status: "confirmation-required",
  });

const previewAsk = Effect.fn("VoiceOrchestrator.previewAsk")(function* (
  input: ToolExecutionInput & {
    readonly call: VoiceOrchestratorToolCall & {
      readonly args: { readonly action: "ask"; readonly utterance: string };
    };
  },
) {
  const preview = yield* requestAskPreview(input);
  return voiceOrchestratorToolCallResultSchema.parse({
    interaction: {
      body: input.call.args.utterance,
      confirmation: preview,
      kind: "confirmation-required",
    },
    method: "voice.orchestrator.tool.call",
    modelResult: confirmationModelResult(preview),
    releaseQualified: false,
    schemaVersion: VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
    scopeId: input.context.scope.id,
  });
});

const statusResult = Effect.fn("VoiceOrchestrator.status")(function* (
  input: ToolExecutionInput,
) {
  const status = yield* input.dependencies.status;
  return voiceOrchestratorToolCallResultSchema.parse({
    interaction: nullValue,
    method: "voice.orchestrator.tool.call",
    modelResult: statusModelResult(status),
    releaseQualified: false,
    schemaVersion: VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
    scopeId: input.context.scope.id,
  });
});

const rejectedCallResult = (
  scopeId: string,
  action: "ask" | "status" | "unknown",
  code: RejectionCode,
): VoiceOrchestratorToolCallResult =>
  voiceOrchestratorToolCallResultSchema.parse({
    interaction: nullValue,
    method: "voice.orchestrator.tool.call",
    modelResult: rejected(action, code),
    releaseQualified: false,
    schemaVersion: VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
    scopeId,
  });

const runToolCall = (input: ToolExecutionInput) =>
  input.call.args.action === "ask"
    ? previewAsk({
        ...input,
        call: input.call as VoiceOrchestratorToolCall & {
          readonly args: {
            readonly action: "ask";
            readonly utterance: string;
          };
        },
      })
    : statusResult(input);

const runAndCache = Effect.fn("VoiceOrchestrator.runAndCache")(function* (
  input: CallStateInput,
) {
  const result = yield* runToolCall(input).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        rejectedCallResult(
          input.active.context.scope.id,
          input.call.args.action,
          runtimeRejectionCode(error),
        ),
      ),
    ),
  );
  return [result, cacheCall(input, result)] as const;
});

const rejectUnavailableContext = (
  input: CallStateInput,
): readonly [VoiceOrchestratorToolCallResult, VoiceOrchestratorState] => {
  const result = rejectedCallResult(
    input.active.context.scope.id,
    input.call.args.action,
    "bridge_unavailable",
  );
  return [result, cacheCall(input, result)];
};

const rejectStaleContext = (
  input: CallStateInput,
): readonly [VoiceOrchestratorToolCallResult, VoiceOrchestratorState] => {
  const contexts = new Map(input.state.contexts);
  contexts.delete(input.active.context.scope.id);
  return [
    rejectedCallResult(
      input.active.context.scope.id,
      input.call.args.action,
      "scope_stale",
    ),
    { contexts },
  ];
};

const executeAdmittedCall = Effect.fn("VoiceOrchestrator.executeAdmittedCall")(
  function* (input: CallStateInput) {
    const current = yield* contextIsCurrent(
      input.dependencies.database,
      input.active.context,
    ).pipe(
      Effect.catch(() => Effect.succeed(undefined as boolean | undefined)),
    );
    if (current === undefined) return rejectUnavailableContext(input);
    if (!current) return rejectStaleContext(input);
    return yield* runAndCache(input);
  },
);

const replayResult = (
  active: ActiveVoiceContext,
  call: VoiceOrchestratorToolCall,
  fingerprint: string,
): undefined | VoiceOrchestratorToolCallResult => {
  const cached = active.calls.get(call.toolCallId);
  if (cached === undefined) return undefined;
  return cached.kind === "legacy" && cached.fingerprint === fingerprint
    ? cached.result
    : rejectedCallResult(
        active.context.scope.id,
        call.args.action,
        "call_conflict",
      );
};

const rejectedStateResult = (
  input: CallFromStateInput,
  code: "capacity_exceeded" | "scope_stale",
) =>
  Effect.succeed([
    rejectedCallResult(input.parameters.scopeId, input.call.args.action, code),
    input.state,
  ] as const);

const callFromState = (input: CallFromStateInput) => {
  const active = input.state.contexts.get(input.parameters.scopeId);
  if (active === undefined) return rejectedStateResult(input, "scope_stale");
  const fingerprint = sha256(JSON.stringify(input.call));
  const replay = replayResult(active, input.call, fingerprint);
  if (replay !== undefined)
    return Effect.succeed([replay, input.state] as const);
  if (active.calls.size >= MAX_VOICE_ORCHESTRATOR_TOOL_CALLS)
    return rejectedStateResult(input, "capacity_exceeded");
  return executeAdmittedCall({
    ...input,
    active,
    context: active.context,
    fingerprint,
  });
};

const makeCallTool =
  (
    dependencies: VoiceOrchestratorDependencies,
    state: SynchronizedRef.SynchronizedRef<VoiceOrchestratorState>,
  ): VoiceOrchestratorService["callTool"] =>
  (parameters) => {
    const action = actionFromUnknown(parameters.call);
    const call = voiceOrchestratorToolCallSchema.safeParse(parameters.call);
    if (!call.success)
      return Effect.succeed(
        rejectedCallResult(parameters.scopeId, action, "invalid_input"),
      );
    return SynchronizedRef.modifyEffect(state, (current) =>
      callFromState({
        call: call.data,
        dependencies,
        parameters,
        state: current,
      }),
    );
  };

export const makeVoiceOrchestratorService = Effect.fn(
  "VoiceOrchestrator.makeService",
)(function* (
  dependencies: VoiceOrchestratorDependencies,
): Effect.fn.Return<VoiceOrchestratorService> {
  const state = yield* SynchronizedRef.make<VoiceOrchestratorState>({
    contexts: new Map(),
  });
  const showContext = SynchronizedRef.modifyEffect(state, (current) =>
    Effect.gen(function* () {
      const context = yield* projectOrchestratorContext(dependencies.database);
      return [context, addContext(current, context)] as const;
    }),
  );
  return {
    callTool: makeCallTool(dependencies, state),
    confirmManagedTurn: makeConfirmManagedTurn(dependencies, state),
    prepareManagedTurn: makePrepareManagedTurn(dependencies, state),
    showContext,
  };
});
