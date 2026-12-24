import type { LocalNodeStatusResult } from "@maiaos/protocol";
import type {
  VoiceManagedTurnConfirmParameters,
  VoiceManagedTurnPreviewParameters,
  VoiceOrchestratorContextShowResult,
  VoiceOrchestratorToolCall,
  VoiceOrchestratorToolCallParameters,
  VoiceOrchestratorToolCallResult,
  VoiceOrchestratorToolResult,
} from "@maiaos/protocol/voice-orchestrator";
import type { Effect } from "effect";

import type { PiManagedRuntimeService } from "../../harness/conversation/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { NodeDatabaseOperations } from "../../storage/database/operations/index.js";
import type { VoicePiRelayDatabaseOperations } from "../storage/index.js";

export const LOCAL_USER_ACTOR_ID = "actor_local_user";

export const MAX_ACTIVE_VOICE_CONTEXTS = 4;

export const utf8 = new TextEncoder();

export type VoiceOrchestratorDatabase = Pick<
  VoicePiRelayDatabaseOperations,
  "dispatchManagedVoiceTurn" | "previewManagedVoiceTurn" | "previewVoicePiRelay"
> &
  Pick<NodeDatabaseOperations, "showActiveWorkspaceContext">;

export type VoiceOrchestratorDependencies = {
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

export type CachedCall =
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

export type ActiveVoiceContext = {
  readonly calls: Map<string, CachedCall>;
  readonly context: VoiceOrchestratorContextShowResult;
};

export type VoiceOrchestratorState = {
  readonly contexts: ReadonlyMap<string, ActiveVoiceContext>;
};

export type RejectionCode = Extract<
  VoiceOrchestratorToolResult,
  { readonly status: "rejected" }
>["error"]["code"];

export type ToolExecutionInput = {
  readonly call: VoiceOrchestratorToolCall;
  readonly context: VoiceOrchestratorContextShowResult;
  readonly dependencies: VoiceOrchestratorDependencies;
};

export type CallStateInput = ToolExecutionInput & {
  readonly active: ActiveVoiceContext;
  readonly fingerprint: string;
  readonly state: VoiceOrchestratorState;
};

export type CallFromStateInput = {
  readonly call: VoiceOrchestratorToolCall;
  readonly dependencies: VoiceOrchestratorDependencies;
  readonly parameters: VoiceOrchestratorToolCallParameters;
  readonly state: VoiceOrchestratorState;
};
