import type {
  RealtimeSetup,
  VoiceOrchestratorCallResult,
  VoiceOrchestratorContext,
  VoiceOrchestratorService,
} from "@maiaos/client-core/single-session";
import type { Effect } from "effect";

import type { RealtimePublicDiagnostic } from "./realtime-public-diagnostic";

export type RealtimeStatus =
  "connected" | "connecting" | "disconnected" | "error";

export type RealtimeTranscriptEntry = {
  readonly id: string;
  readonly role: "assistant" | "user";
  readonly text: string;
};

export type GatewayRealtimeSessionProps = {
  readonly captureManagedVoice?: (context: VoiceOrchestratorContext) => ((
    raw: unknown,
  ) => Effect.Effect<unknown, unknown>) & {
    readonly revoke: () => void;
  };
  readonly feedbackMuted: boolean;
  readonly listening: boolean;
  readonly onError: (diagnostic?: RealtimePublicDiagnostic) => void;
  readonly onStatus: (status: RealtimeStatus) => void;
  readonly onToolResult: (result: VoiceOrchestratorCallResult) => void;
  readonly onTranscript: (entries: readonly RealtimeTranscriptEntry[]) => void;
  readonly orchestrator: VoiceOrchestratorService;
  readonly orchestratorContext: VoiceOrchestratorContext;
  readonly setup: RealtimeSetup;
  readonly stream: unknown;
};
