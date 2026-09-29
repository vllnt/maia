import { MaiaClientError } from "@maiaos/sdk";
import {
  type VoiceOrchestratorClient,
  VoiceOrchestratorClientError,
  type VoiceOrchestratorContextShowResult,
  type VoiceOrchestratorToolCallResult,
} from "@maiaos/sdk/voice-orchestrator";
import type {
  VoicePiRelayClient,
  VoicePiRelayPreviewResult,
  VoicePiRelayReconcileResult,
  VoicePiRelayResult,
} from "@maiaos/sdk/voice-pi-relay";
import { Effect } from "effect";

import type {
  WorkspaceScope,
  WorkspaceScopeService,
} from "../workspace-scope/index.js";

export const MAX_VOICE_PROPOSAL_BYTES = 4096;
export const REALTIME_GATEWAY_URL =
  "wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=openai%2Fgpt-realtime-2";

export type SingleSessionClientErrorReason =
  | "bounds_exceeded"
  | "credential_unavailable"
  | "denied"
  | "offline"
  | "protocol_rejected"
  | "saturated"
  | "stale"
  | "timed_out";

export class SingleSessionClientError extends Error {
  readonly _tag = "SingleSessionClientError";
  readonly capability:
    "voice.orchestrator" | "voice.proposal" | "voice.realtime.token";
  readonly reason: SingleSessionClientErrorReason;

  constructor(input: {
    readonly capability:
      "voice.orchestrator" | "voice.proposal" | "voice.realtime.token";
    readonly message: string;
    readonly reason: SingleSessionClientErrorReason;
  }) {
    super(input.message);
    this.name = "SingleSessionClientError";
    this.capability = input.capability;
    this.reason = input.reason;
  }
}

export type { VoiceOrchestratorToolResult } from "@maiaos/sdk/voice-orchestrator";
export {
  voiceOrchestratorToolCallSchema,
  voiceOrchestratorToolResultSchema,
} from "@maiaos/sdk/voice-orchestrator";

export type VoiceOrchestratorCallResult = VoiceOrchestratorToolCallResult;
export type VoiceOrchestratorContext = VoiceOrchestratorContextShowResult;

export type RealtimeSetup = {
  readonly expiresAt: number;
  readonly token: string;
  readonly tools: readonly [];
  readonly url: string;
};

export type VoiceOrchestratorService = {
  readonly call: (
    scopeId: string,
    call: unknown,
  ) => Effect.Effect<VoiceOrchestratorToolCallResult, SingleSessionClientError>;
  readonly context: (
    scope: WorkspaceScope,
  ) => Effect.Effect<
    VoiceOrchestratorContextShowResult,
    SingleSessionClientError
  >;
};

export type RealtimeTokenService = {
  readonly issue: () => Effect.Effect<RealtimeSetup, SingleSessionClientError>;
};

export type VoicePiRelayErrorReason =
  | "cancelled"
  | "denied"
  | "offline"
  | "outcome_unknown"
  | "protocol_rejected"
  | "stale"
  | "unavailable";

export class VoicePiRelayError extends Error {
  readonly _tag = "VoicePiRelayError";
  readonly reason: VoicePiRelayErrorReason;
  readonly sessionId?: string;

  constructor(input: {
    readonly message: string;
    readonly reason: VoicePiRelayErrorReason;
    readonly sessionId?: string;
  }) {
    super(input.message);
    this.name = "VoicePiRelayError";
    this.reason = input.reason;
    this.sessionId = input.sessionId;
  }
}

export type VoicePiRelayPreviewInput = {
  readonly body: string;
  readonly commandId: string;
  readonly scope: WorkspaceScope;
};

export type VoicePiRelayConfirmation = {
  readonly body: string;
  readonly commandId: string;
  readonly expectedContextRevision: string;
  readonly expectedWorkspaceRevision: string;
  readonly expiresAt: string;
  readonly proof: string;
  readonly sessionId: string;
  readonly workspaceId: string;
};

export type VoicePiRelayRecoveryRecord = {
  readonly confirmation: VoicePiRelayConfirmation;
  readonly source: "text" | "voice";
};

export type VoicePiRelayRecoveryRegistry = {
  readonly get: (scope: WorkspaceScope) => {
    readonly record?: VoicePiRelayRecoveryRecord;
  };
  readonly put: (
    scope: WorkspaceScope,
    record: VoicePiRelayRecoveryRecord,
  ) => boolean;
  readonly remove: (scope: WorkspaceScope, commandId: string) => void;
};

const MAX_VOICE_PI_RELAY_RECOVERIES = 32;

const relayRecoveryScopeKey = (scope: WorkspaceScope): string =>
  [
    scope.workspace.id,
    scope.context.systemPromptInput.focus.projectId,
    scope.context.systemPromptInput.focus.repositoryId,
  ].join("/");

export const makeVoicePiRelayRecoveryRegistry =
  (): VoicePiRelayRecoveryRegistry => {
    const records = new Map<string, VoicePiRelayRecoveryRecord>();
    return {
      get: (scope) => {
        const record = records.get(relayRecoveryScopeKey(scope));
        return record === undefined ? {} : { record };
      },
      put: (scope, record) => {
        const key = relayRecoveryScopeKey(scope);
        const existing = records.get(key);
        if (
          (existing !== undefined &&
            existing.confirmation.commandId !==
              record.confirmation.commandId) ||
          (existing === undefined &&
            records.size >= MAX_VOICE_PI_RELAY_RECOVERIES)
        )
          return false;
        records.set(key, record);
        return true;
      },
      remove: (scope, commandId) => {
        const key = relayRecoveryScopeKey(scope);
        if (records.get(key)?.confirmation.commandId === commandId)
          records.delete(key);
      },
    };
  };

export type VoicePiRelayService = {
  readonly preview: (
    input: VoicePiRelayPreviewInput,
  ) => Effect.Effect<VoicePiRelayConfirmation, VoicePiRelayError>;
  readonly reconcile: (
    commandId: string,
  ) => Effect.Effect<VoicePiRelayReconcileResult, VoicePiRelayError>;
  readonly relay: (
    confirmation: VoicePiRelayConfirmation,
  ) => Effect.Effect<VoicePiRelayResult, VoicePiRelayError>;
};

export type SingleSessionPlatform = {
  readonly orchestrator: VoiceOrchestratorService;
  readonly piRelay: VoicePiRelayService;
  readonly realtimeAvailability: "desktop-local" | "unavailable";
  readonly realtimeToken: RealtimeTokenService;
  readonly sessionAvailability: "desktop-local" | "unavailable";
  readonly workspaceContext: WorkspaceScopeService;
};

const textEncoder = new TextEncoder();

let voiceOrchestratorSequence = 0;
const nextVoiceOrchestratorMessageId = (operation: "call" | "context") => {
  voiceOrchestratorSequence = (voiceOrchestratorSequence + 1) % 1_000_000_000;
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "");
  return `voice_orchestrator_${operation}_${random ?? `${Date.now().toString(36)}_${String(voiceOrchestratorSequence)}`}`;
};

const orchestratorError = (error: unknown): SingleSessionClientError =>
  error instanceof SingleSessionClientError
    ? error
    : new SingleSessionClientError({
        capability: "voice.orchestrator",
        message: "The Maia Node voice orchestrator request failed.",
        reason:
          (error instanceof MaiaClientError ||
            error instanceof VoiceOrchestratorClientError) &&
          (error.code === "invalid_request" ||
            error.code === "invalid_response")
            ? "protocol_rejected"
            : "offline",
      });

const orchestratorContextMatchesScope = (
  context: VoiceOrchestratorContextShowResult,
  scope: WorkspaceScope,
): boolean =>
  context.scope.workspaceId === scope.workspace.id &&
  context.scope.workspaceRevision === scope.workspace.revision &&
  context.scope.contextRevision === scope.context.contextRevision;

const staleOrchestratorContext = (): SingleSessionClientError =>
  new SingleSessionClientError({
    capability: "voice.orchestrator",
    message: "The Maia Node voice orchestrator scope changed.",
    reason: "stale",
  });

export const makeVoiceOrchestratorService = (
  client: VoiceOrchestratorClient,
): VoiceOrchestratorService => ({
  call: (scopeId, call) =>
    Effect.tryPromise({
      catch: orchestratorError,
      try: (signal) =>
        client.callVoiceOrchestratorTool(
          { call, scopeId },
          { messageId: nextVoiceOrchestratorMessageId("call"), signal },
        ),
    }),
  context: (scope) =>
    Effect.tryPromise({
      catch: orchestratorError,
      try: (signal) =>
        client.showVoiceOrchestratorContext(
          {},
          { messageId: nextVoiceOrchestratorMessageId("context"), signal },
        ),
    }).pipe(
      Effect.flatMap((context) =>
        orchestratorContextMatchesScope(context, scope)
          ? Effect.succeed(context)
          : Effect.fail(staleOrchestratorContext()),
      ),
    ),
});

export const unavailableVoiceOrchestratorService: VoiceOrchestratorService = {
  call: () =>
    Effect.fail(
      new SingleSessionClientError({
        capability: "voice.orchestrator",
        message: "The Maia Node voice orchestrator is unavailable.",
        reason: "offline",
      }),
    ),
  context: () =>
    Effect.fail(
      new SingleSessionClientError({
        capability: "voice.orchestrator",
        message: "The Maia Node voice orchestrator is unavailable.",
        reason: "offline",
      }),
    ),
};

export const validateVoiceProposal = (input: {
  readonly body: string;
}): Effect.Effect<{ readonly body: string }, SingleSessionClientError> => {
  const bytes = textEncoder.encode(input.body).byteLength;
  return input.body.trim().length > 0 && bytes <= MAX_VOICE_PROPOSAL_BYTES
    ? Effect.succeed(input)
    : Effect.fail(
        new SingleSessionClientError({
          capability: "voice.proposal",
          message:
            "The proposed Pi message is empty or exceeds its byte bound.",
          reason: "bounds_exceeded",
        }),
      );
};

const isExactSetupRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) =>
    ["expiresAt", "token", "tools", "url"].includes(key),
  );

const parseGatewayUrl = (value: unknown): string | undefined =>
  value === REALTIME_GATEWAY_URL ? value : undefined;

const validRealtimeToken = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length >= 16 &&
  value.length <= 2 * 1024 &&
  /^vcst_[A-Za-z0-9_-]+$/u.test(value);

const validRealtimeExpiry = (
  value: unknown,
  nowSeconds: number,
): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value > nowSeconds &&
  value <= nowSeconds + 5 * 60;

const parseRealtimeSetup = (
  value: unknown,
  nowSeconds: number,
): RealtimeSetup | undefined => {
  if (!isExactSetupRecord(value)) return undefined;
  const { expiresAt, token, tools } = value;
  const url = parseGatewayUrl(value.url);
  if (
    !validRealtimeToken(token) ||
    url === undefined ||
    !Array.isArray(tools) ||
    tools.length > 0 ||
    !validRealtimeExpiry(expiresAt, nowSeconds)
  )
    return undefined;
  return { expiresAt, token, tools: [], url };
};

const invalidRealtimeSetup = (): Effect.Effect<
  never,
  SingleSessionClientError
> =>
  Effect.fail(
    new SingleSessionClientError({
      capability: "voice.realtime.token",
      message: "The native realtime token response was rejected.",
      reason: "protocol_rejected",
    }),
  );

export const validateRealtimeSetup = (
  value: unknown,
  nowSeconds = Math.floor(Date.now() / 1000),
): Effect.Effect<RealtimeSetup, SingleSessionClientError> => {
  const setup = parseRealtimeSetup(value, nowSeconds);
  return setup === undefined ? invalidRealtimeSetup() : Effect.succeed(setup);
};

const relayErrorReason = (error: unknown): VoicePiRelayErrorReason => {
  if (error instanceof VoicePiRelayError) return error.reason;
  if (error instanceof MaiaClientError) {
    const reason =
      error.cause !== null && typeof error.cause === "object"
        ? Reflect.get(error.cause, "reason")
        : undefined;
    if (reason === "outcome_unknown") return "outcome_unknown";
    if (reason === "cancelled_before_dispatch" || error.code === "cancelled")
      return "cancelled";
    if (reason === "storage_conflict") return "stale";
    if (reason === "command_not_implemented") return "unavailable";
    if (reason === "action_denied" || reason === "forbidden") return "denied";
    if (
      reason === "response_invalid" ||
      error.code === "invalid_request" ||
      error.code === "invalid_response"
    )
      return "protocol_rejected";
  }
  return "offline";
};

const relayError = (error: unknown, sessionId?: string): VoicePiRelayError =>
  error instanceof VoicePiRelayError
    ? error
    : new VoicePiRelayError({
        message: "The confirmed Pi relay request failed.",
        reason: relayErrorReason(error),
        sessionId,
      });

let voiceRelaySequence = 0;
type VoiceRelayOperation = "preview" | "reconcile" | "send";
const nextRelayMessageId = (operation: VoiceRelayOperation): string => {
  voiceRelaySequence = (voiceRelaySequence + 1) % 1_000_000_000;
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "");
  return `voice_pi_relay_${operation}_${random ?? `${Date.now().toString(36)}_${String(voiceRelaySequence)}`}`;
};

const confirmationFromPreview = (
  input: VoicePiRelayPreviewInput,
  preview: VoicePiRelayPreviewResult,
): VoicePiRelayConfirmation => ({
  body: input.body,
  commandId: preview.commandId,
  expectedContextRevision: preview.contextRevision,
  expectedWorkspaceRevision: preview.workspaceRevision,
  expiresAt: preview.expiresAt,
  proof: preview.proof,
  sessionId: preview.sessionId,
  workspaceId: preview.workspaceId,
});

const previewVoiceRelay = (
  client: VoicePiRelayClient,
  input: VoicePiRelayPreviewInput,
) =>
  Effect.tryPromise({
    catch: (error) => relayError(error),
    try: async (signal) => {
      const preview = await client.previewVoiceToPi(
        {
          body: input.body,
          commandId: input.commandId,
          expectedContextRevision: input.scope.context.contextRevision,
          expectedWorkspaceRevision: input.scope.workspace.revision,
          workspaceId: input.scope.workspace.id,
        },
        { messageId: nextRelayMessageId("preview"), signal },
      );
      return confirmationFromPreview(input, preview);
    },
  });

const reconcileVoiceRelay = (client: VoicePiRelayClient, commandId: string) =>
  Effect.tryPromise({
    catch: (error) => relayError(error),
    try: (signal) =>
      client.reconcileVoiceToPi(
        { commandId },
        { messageId: nextRelayMessageId("reconcile"), signal },
      ),
  });

const sendConfirmedVoiceRelay = (
  client: VoicePiRelayClient,
  confirmation: VoicePiRelayConfirmation,
) =>
  Effect.tryPromise({
    catch: (error) => relayError(error, confirmation.sessionId),
    try: (signal) =>
      client.relayVoiceToPi(
        {
          body: confirmation.body,
          commandId: confirmation.commandId,
          expectedContextRevision: confirmation.expectedContextRevision,
          expectedWorkspaceRevision: confirmation.expectedWorkspaceRevision,
          proof: confirmation.proof,
          sessionId: confirmation.sessionId,
          workspaceId: confirmation.workspaceId,
        },
        { messageId: nextRelayMessageId("send"), signal },
      ),
  });

export const makeVoicePiRelayService = (
  client: VoicePiRelayClient,
): VoicePiRelayService => ({
  preview: (input) => previewVoiceRelay(client, input),
  reconcile: (commandId) => reconcileVoiceRelay(client, commandId),
  relay: (confirmation) => sendConfirmedVoiceRelay(client, confirmation),
});

const unavailableRelay = () =>
  Effect.fail(
    new VoicePiRelayError({
      message: "Pi relay is available only in the reviewed Maia Desktop host.",
      reason: "unavailable",
    }),
  );

export const unavailableVoicePiRelayService: VoicePiRelayService = {
  preview: unavailableRelay,
  reconcile: unavailableRelay,
  relay: unavailableRelay,
};

export const unavailableRealtimeTokenService: RealtimeTokenService = {
  issue: () =>
    Effect.fail(
      new SingleSessionClientError({
        capability: "voice.realtime.token",
        message:
          "Realtime voice is available only in the reviewed Maia Desktop host.",
        reason: "offline",
      }),
    ),
};
