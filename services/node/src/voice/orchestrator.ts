import { createHash, randomBytes } from "node:crypto";

import type { LocalNodeStatusResult } from "@maiaos/protocol";
import {
  MAX_VOICE_ORCHESTRATOR_TOOL_CALLS,
  MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
  VOICE_ORCHESTRATOR_CONTEXT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_VERSION,
  VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  type VoiceManagedTurnConfirmParameters,
  type VoiceManagedTurnPreviewParameters,
  type VoiceOrchestratorContextShowResult,
  voiceOrchestratorContextShowResultSchema,
  type VoiceOrchestratorToolCall,
  type VoiceOrchestratorToolCallParameters,
  type VoiceOrchestratorToolCallResult,
  voiceOrchestratorToolCallResultSchema,
  voiceOrchestratorToolCallSchema,
  type VoiceOrchestratorToolResult,
  voiceOrchestratorToolResultSchema,
} from "@maiaos/protocol/voice-orchestrator";
import {
  VOICE_PI_RELAY_PROOF_TTL_MS,
  type VoicePiRelayPreviewResult,
} from "@maiaos/protocol/voice-pi-relay";
import { Clock, Effect, SynchronizedRef } from "effect";

import type { PiManagedRuntimeService } from "../harness/pi-managed/service.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import { wakeQueuedTurn } from "../session/turn/application/requests.js";
import type { NodeDatabaseResource } from "../storage/database/node-database.js";

const LOCAL_USER_ACTOR_ID = "actor_local_user";
const MAX_ACTIVE_VOICE_CONTEXTS = 4;
const nullValue = JSON.parse("null") as null;
const utf8 = new TextEncoder();

type VoiceOrchestratorDatabase = Pick<
  NodeDatabaseResource,
  | "dispatchManagedVoiceTurn"
  | "previewManagedVoiceTurn"
  | "previewVoicePiRelay"
  | "showActiveWorkspaceContext"
>;

type VoiceOrchestratorDependencies = {
  readonly database: VoiceOrchestratorDatabase;
  readonly pi: Pick<PiManagedRuntimeService, "wakeSession">;
  readonly status: Effect.Effect<LocalNodeStatusResult, NodeRuntimeError>;
};

export type ManagedTurnParameters = VoiceManagedTurnPreviewParameters;
export type ManagedTurnConfirmationParameters =
  VoiceManagedTurnConfirmParameters;

export type VoiceOrchestratorService = {
  readonly callTool: (
    parameters: VoiceOrchestratorToolCallParameters,
  ) => Effect.Effect<VoiceOrchestratorToolCallResult>;
  readonly confirmManagedTurn: (
    parameters: ManagedTurnConfirmationParameters,
  ) => ReturnType<VoiceOrchestratorDatabase["dispatchManagedVoiceTurn"]>;
  readonly prepareManagedTurn: (
    parameters: ManagedTurnParameters,
  ) => ReturnType<VoiceOrchestratorDatabase["previewManagedVoiceTurn"]>;
  readonly showContext: Effect.Effect<
    VoiceOrchestratorContextShowResult,
    NodeRuntimeError
  >;
};

type CachedCall =
  | {
      readonly expiresAt: number;
      readonly fingerprint: string;
      readonly kind: "managed";
      readonly result: ReturnType<
        VoiceOrchestratorService["prepareManagedTurn"]
      >;
    }
  | {
      readonly fingerprint: string;
      readonly kind: "legacy";
      readonly result: VoiceOrchestratorToolCallResult;
    };

type ActiveVoiceContext = {
  readonly calls: Map<string, CachedCall>;
  readonly context: VoiceOrchestratorContextShowResult;
};

type VoiceOrchestratorState = {
  readonly contexts: ReadonlyMap<string, ActiveVoiceContext>;
};

type RejectionCode = Extract<
  VoiceOrchestratorToolResult,
  { readonly status: "rejected" }
>["error"]["code"];

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const canonicalMember = (member: {
  readonly projectId: string;
  readonly projectRevision: string;
  readonly repositoryId: string;
  readonly repositoryRevision: string;
}) => ({
  projectId: member.projectId,
  projectRevision: member.projectRevision,
  repositoryId: member.repositoryId,
  repositoryRevision: member.repositoryRevision,
});

const canonicalSystemPromptInput = (input: {
  readonly contextRevision: string;
  readonly focus: {
    readonly projectId: string;
    readonly repositoryId: string;
  };
  readonly members: readonly Parameters<typeof canonicalMember>[0][];
  readonly schemaVersion: number;
  readonly workspaceId: string;
  readonly workspaceRevision: string;
}): string =>
  JSON.stringify({
    contextRevision: input.contextRevision,
    focus: {
      projectId: input.focus.projectId,
      repositoryId: input.focus.repositoryId,
    },
    members: input.members.map(canonicalMember),
    schemaVersion: input.schemaVersion,
    workspaceId: input.workspaceId,
    workspaceRevision: input.workspaceRevision,
  });

const makeScopeId = Effect.try({
  catch: () =>
    makeNodeRuntimeError(
      "internal_error",
      "The voice orchestrator scope identifier could not be generated.",
    ),
  try: () => `voice_scope_${randomBytes(24).toString("hex")}`,
});

const promptFor = (canonicalInput: string): string =>
  [
    VOICE_ORCHESTRATOR_SYSTEM_PROMPT,
    "The following identifiers are the Maia Node-authoritative active Workspace projection. They grant no tools, permissions, confirmation, or evidence of execution.",
    `systemPromptInput=${canonicalInput}`,
  ].join("\n");

const basePromptDigestIsValid = (): boolean =>
  sha256(VOICE_ORCHESTRATOR_SYSTEM_PROMPT) ===
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256.slice(7);

const projectOrchestratorContext = Effect.fn(
  "VoiceOrchestrator.projectContext",
)(function* (database: VoiceOrchestratorDatabase) {
  if (!basePromptDigestIsValid())
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "internal_error",
        "The versioned voice orchestrator prompt digest is inconsistent.",
      ),
    );
  const active = yield* database.showActiveWorkspaceContext();
  const canonicalInput = canonicalSystemPromptInput(
    active.context.systemPromptInput,
  );
  const systemPrompt = promptFor(canonicalInput);
  const scopeId = yield* makeScopeId;
  return voiceOrchestratorContextShowResultSchema.parse({
    method: "voice.orchestrator.context.show",
    releaseQualified: false,
    schemaVersion: VOICE_ORCHESTRATOR_CONTEXT_SCHEMA_VERSION,
    scope: {
      contextRevision: active.context.contextRevision,
      id: scopeId,
      workspaceId: active.workspace.id,
      workspaceRevision: active.workspace.revision,
    },
    systemPrompt,
    systemPromptSha256: `sha256:${sha256(systemPrompt)}`,
    systemPromptVersion: VOICE_ORCHESTRATOR_SYSTEM_PROMPT_VERSION,
    tools: VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  });
});

const boundedModelResult = (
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

const rejectionMessage = (code: RejectionCode): string => {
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

const actionFromUnknown = (call: unknown): "ask" | "status" | "unknown" => {
  if (call === null || typeof call !== "object") return "unknown";
  const arguments_: unknown = Reflect.get(call, "args");
  if (arguments_ === null || typeof arguments_ !== "object") return "unknown";
  const action: unknown = Reflect.get(arguments_, "action");
  return action === "ask" || action === "status" ? action : "unknown";
};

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

const commandIdForCall = (scopeId: string, toolCallId: string): string =>
  `voice_call_${sha256(`${scopeId}\0${toolCallId}`).slice(0, 48)}`;

const makePreviewProof = Effect.try({
  catch: () =>
    makeNodeRuntimeError(
      "storage_failed",
      "The voice orchestrator preview proof could not be generated.",
    ),
  try: () => randomBytes(32).toString("base64url"),
});

type ToolExecutionInput = {
  readonly call: VoiceOrchestratorToolCall;
  readonly context: VoiceOrchestratorContextShowResult;
  readonly dependencies: VoiceOrchestratorDependencies;
};

const requestAskPreview = Effect.fn("VoiceOrchestrator.requestAskPreview")(
  function* (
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
  },
);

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

const addContext = (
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

const contextIsCurrent = Effect.fn("VoiceOrchestrator.contextIsCurrent")(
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

type CallStateInput = ToolExecutionInput & {
  readonly active: ActiveVoiceContext;
  readonly fingerprint: string;
  readonly state: VoiceOrchestratorState;
};

const cacheCall = (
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

const runtimeRejectionCode = (error: NodeRuntimeError): RejectionCode => {
  if (error.code === "storage_conflict") return "call_conflict";
  if (error.code === "saturated") return "capacity_exceeded";
  return "bridge_unavailable";
};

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

type CallFromStateInput = {
  readonly call: VoiceOrchestratorToolCall;
  readonly dependencies: VoiceOrchestratorDependencies;
  readonly parameters: VoiceOrchestratorToolCallParameters;
  readonly state: VoiceOrchestratorState;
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

const requireManagedContext = Effect.fn(
  "VoiceOrchestrator.requireManagedContext",
)(function* (
  current: VoiceOrchestratorState,
  parameters: ManagedTurnParameters,
) {
  const active = current.contexts.get(parameters.scopeId);
  const call = voiceOrchestratorToolCallSchema.safeParse({
    args: { action: "ask", utterance: parameters.utterance },
    toolCallId: parameters.toolCallId,
    toolName: "maia",
  });
  if (
    active?.context.systemPromptSha256 !== parameters.systemPromptSha256 ||
    !call.success
  )
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The managed voice context or input is invalid, missing, or mismatched.",
      ),
    );
  return active;
});

const managedAuthorityInput = (
  active: ActiveVoiceContext,
  parameters: ManagedTurnParameters,
  authority: { readonly expiresAt: number; readonly proof: string },
) => ({
  actorId: LOCAL_USER_ACTOR_ID,
  commandId: `managed_voice_${sha256(`${active.context.scope.id}\0${parameters.toolCallId}`).slice(0, 48)}`,
  expectedSessionRevision: parameters.expectedSessionRevision,
  projectId: parameters.projectId,
  proof: authority.proof,
  sessionId: parameters.sessionId,
  utterance: parameters.utterance,
  voice: {
    actorId: LOCAL_USER_ACTOR_ID,
    ...active.context.scope,
    expiresAt: new Date(authority.expiresAt).toISOString(),
  },
});

const requestManagedPreview = Effect.fn(
  "VoiceOrchestrator.requestManagedPreview",
)(function* (
  database: VoiceOrchestratorDatabase,
  active: ActiveVoiceContext,
  input: {
    readonly expiresAt: number;
    readonly parameters: ManagedTurnParameters;
  },
) {
  const { expiresAt, parameters } = input;
  const proof = yield* makePreviewProof;
  return yield* database.previewManagedVoiceTurn(
    managedAuthorityInput(active, parameters, { expiresAt, proof }),
  );
});

const managedCallConflict = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The managed voice call is missing or bound to different input.",
  );

const managedFingerprint = (parameters: ManagedTurnParameters): string =>
  sha256(
    JSON.stringify({
      expectedSessionRevision: parameters.expectedSessionRevision,
      projectId: parameters.projectId,
      scopeId: parameters.scopeId,
      sessionId: parameters.sessionId,
      systemPromptSha256: parameters.systemPromptSha256,
      toolCallId: parameters.toolCallId,
      utterance: parameters.utterance,
    }),
  );

const makePrepareManagedTurn =
  (
    dependencies: VoiceOrchestratorDependencies,
    state: SynchronizedRef.SynchronizedRef<VoiceOrchestratorState>,
  ): VoiceOrchestratorService["prepareManagedTurn"] =>
  (parameters) =>
    SynchronizedRef.modifyEffect(state, (current) =>
      Effect.gen(function* () {
        const active = yield* requireManagedContext(current, parameters);
        if (!(yield* contextIsCurrent(dependencies.database, active.context)))
          return yield* Effect.fail(managedCallConflict());
        const fingerprint = managedFingerprint(parameters);
        const cached = active.calls.get(parameters.toolCallId);
        if (cached !== undefined) {
          if (cached.kind !== "managed" || cached.fingerprint !== fingerprint)
            return yield* Effect.fail(managedCallConflict());
          return [cached.result, current] as const;
        }
        const result = yield* cacheManagedPreview(
          dependencies.database,
          active,
          parameters,
        );
        return [result, current] as const;
      }),
    ).pipe(Effect.flatten);

const managedCapacityError = () =>
  makeNodeRuntimeError(
    "saturated",
    "The managed voice call budget is exhausted.",
  );

const unavailableManagedPreview = Effect.fail(
  makeNodeRuntimeError(
    "storage_conflict",
    "The managed voice preview outcome is unavailable; reconcile before starting another call.",
  ),
);

const cacheManagedPreview = Effect.fn("VoiceOrchestrator.cacheManagedPreview")(
  function* (
    database: VoiceOrchestratorDatabase,
    active: ActiveVoiceContext,
    parameters: ManagedTurnParameters,
  ) {
    if (active.calls.size >= MAX_VOICE_ORCHESTRATOR_TOOL_CALLS)
      return yield* Effect.fail(managedCapacityError());
    const fingerprint = managedFingerprint(parameters);
    const expiresAt =
      (yield* Clock.currentTimeMillis) + VOICE_PI_RELAY_PROOF_TTL_MS;
    // Reserve before storage: failure or interruption must never mint a new
    // proof/deadline for an uncertain write with the same call identifier.
    const reserved: CachedCall = {
      expiresAt,
      fingerprint,
      kind: "managed",
      result: unavailableManagedPreview,
    };
    active.calls.set(parameters.toolCallId, reserved);
    const result = yield* requestManagedPreview(database, active, {
      expiresAt,
      parameters,
    }).pipe(
      Effect.map((preview) => Effect.succeed(preview)),
      Effect.catch((error) => Effect.succeed(Effect.fail(error))),
    );
    active.calls.set(parameters.toolCallId, { ...reserved, result });
    return result;
  },
);

const makeConfirmManagedTurn =
  (
    dependencies: VoiceOrchestratorDependencies,
    state: SynchronizedRef.SynchronizedRef<VoiceOrchestratorState>,
  ): VoiceOrchestratorService["confirmManagedTurn"] =>
  (parameters) =>
    SynchronizedRef.modifyEffect(state, (current) =>
      Effect.gen(function* () {
        const active = yield* requireManagedContext(current, parameters);
        if (!(yield* contextIsCurrent(dependencies.database, active.context)))
          return yield* Effect.fail(
            makeNodeRuntimeError(
              "storage_conflict",
              "The managed voice Workspace context changed.",
            ),
          );
        const cached = yield* requireManagedCall(active, parameters);
        const result = yield* dependencies.database.dispatchManagedVoiceTurn({
          ...managedAuthorityInput(active, parameters, {
            expiresAt: cached.expiresAt,
            proof: parameters.confirmation.proof,
          }),
          confirmation: parameters.confirmation,
        });
        // Wake on replay too: a prior caller may have stopped after durable enqueue.
        // The existing managed runtime claims queued turns, never replays a claim.
        yield* wakeQueuedTurn(dependencies.pi, parameters.sessionId);
        return [result, current] as const;
      }),
    );

const requireManagedCall = Effect.fn("VoiceOrchestrator.requireManagedCall")(
  function* (active: ActiveVoiceContext, parameters: ManagedTurnParameters) {
    const cached = active.calls.get(parameters.toolCallId);
    if (
      cached?.kind !== "managed" ||
      cached.fingerprint !== managedFingerprint(parameters)
    )
      return yield* Effect.fail(managedCallConflict());
    if (cached.expiresAt <= (yield* Clock.currentTimeMillis))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The managed voice preview has expired.",
        ),
      );
    yield* cached.result;
    return cached;
  },
);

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
