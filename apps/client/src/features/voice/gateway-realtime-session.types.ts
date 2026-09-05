import type { RealtimeSetup } from "@maiaos/client-core/single-session";

export type RealtimeTranscriptEntry = {
  readonly id: string;
  readonly role: "assistant" | "user";
  readonly text: string;
};

export type GatewayRealtimeSessionProps = {
  readonly feedbackMuted: boolean;
  readonly listening: boolean;
  readonly onError: () => void;
  readonly onInputTranscript: (transcript: string) => void;
  readonly onStatus: (
    status: "connected" | "connecting" | "disconnected" | "error",
  ) => void;
  readonly onTranscript: (entries: readonly RealtimeTranscriptEntry[]) => void;
  readonly setup: RealtimeSetup;
  readonly stream: MediaStream;
  readonly systemPrompt: string;
};
