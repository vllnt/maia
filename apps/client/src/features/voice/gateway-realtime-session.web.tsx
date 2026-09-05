import { type RefObject, useCallback, useEffect, useMemo, useRef } from "react";

import { gateway } from "@ai-sdk/gateway";
import { experimental_useRealtime as useRealtime } from "@ai-sdk/react";

import type {
  GatewayRealtimeSessionProps,
  RealtimeTranscriptEntry,
} from "./gateway-realtime-session.types";

const modelId = "openai/gpt-realtime-2";
const maximumRealtimeEvents = 32;
const maximumRealtimeMessages = 64;
const maximumTranscriptCharacters = 64 * 1024;
const maximumTranscriptEntryCharacters = 16 * 1024;

const makeSessionConfig = (systemPrompt: string, feedbackMuted: boolean) => ({
  inputAudioTranscription: {},
  instructions: systemPrompt,
  outputAudioTranscription: {},
  outputModalities: (feedbackMuted ? ["text"] : ["audio"]) as (
    "audio" | "text"
  )[],
  turnDetection: { type: "server-vad" as const },
  voice: "alloy",
});

type RealtimeResult = ReturnType<typeof useRealtime>;
type CallbackRef = RefObject<
  Pick<
    GatewayRealtimeSessionProps,
    "onError" | "onInputTranscript" | "onStatus" | "onTranscript"
  >
>;

const setupDataUrl = (setup: GatewayRealtimeSessionProps["setup"]): string =>
  `data:application/json;charset=utf-8,${encodeURIComponent(
    JSON.stringify({
      expiresAt: setup.expiresAt,
      token: setup.token,
      tools: [],
      url: setup.url,
    }),
  )}`;

const messageText = (message: {
  readonly parts: readonly { readonly text?: string; readonly type: string }[];
}): string =>
  message.parts
    .filter(
      (part): part is { readonly text: string; readonly type: "text" } =>
        part.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("");

const transcriptEntries = (
  messages: RealtimeResult["messages"],
): readonly RealtimeTranscriptEntry[] =>
  messages
    .flatMap<RealtimeTranscriptEntry>((message) => {
      const text = messageText(message);
      return text.length > 0 &&
        (message.role === "assistant" || message.role === "user")
        ? [
            {
              id: message.id,
              role: message.role,
              text: text.slice(0, maximumTranscriptEntryCharacters),
            },
          ]
        : [];
    })
    .slice(-maximumRealtimeMessages);

const useCallbackRef = (props: GatewayRealtimeSessionProps): CallbackRef => {
  const callbacks = useRef({
    onError: props.onError,
    onInputTranscript: props.onInputTranscript,
    onStatus: props.onStatus,
    onTranscript: props.onTranscript,
  });
  useEffect(() => {
    callbacks.current = {
      onError: props.onError,
      onInputTranscript: props.onInputTranscript,
      onStatus: props.onStatus,
      onTranscript: props.onTranscript,
    };
  }, [
    props.onError,
    props.onInputTranscript,
    props.onStatus,
    props.onTranscript,
  ]);
  return callbacks;
};

const useCurrentRealtime = (realtime: RealtimeResult) => {
  const realtimeRef = useRef(realtime);
  useEffect(() => {
    realtimeRef.current = realtime;
  }, [realtime]);
  return realtimeRef;
};

const useConnection = (realtime: RealtimeResult): void => {
  const realtimeRef = useCurrentRealtime(realtime);
  const connect = useCallback(
    async () => realtimeRef.current.connect(),
    [realtimeRef],
  );
  const disconnect = useCallback(() => {
    realtimeRef.current.disconnect();
  }, [realtimeRef]);
  useEffect(() => {
    void connect();
    return disconnect;
  }, [connect, disconnect]);
};

const useProjections = (
  realtime: RealtimeResult,
  callbacks: CallbackRef,
): void => {
  useEffect(() => {
    callbacks.current.onStatus(realtime.status);
  }, [callbacks, realtime.status]);
  useEffect(() => {
    callbacks.current.onTranscript(transcriptEntries(realtime.messages));
  }, [callbacks, realtime.messages]);
};

const useRetentionGuard = (
  realtime: RealtimeResult,
  callbacks: CallbackRef,
): void => {
  const tripped = useRef(false);
  useEffect(() => {
    const characters = realtime.messages.reduce(
      (total, message) => total + messageText(message).length,
      0,
    );
    if (
      tripped.current ||
      (realtime.messages.length <= maximumRealtimeMessages &&
        characters <= maximumTranscriptCharacters)
    )
      return;
    tripped.current = true;
    realtime.disconnect();
    callbacks.current.onError();
  }, [callbacks, realtime]);
};

const useAudioCapture = (
  realtime: RealtimeResult,
  props: Pick<GatewayRealtimeSessionProps, "listening" | "stream">,
): void => {
  const realtimeRef = useCurrentRealtime(realtime);
  useEffect(() => {
    if (realtime.status !== "connected" || !props.listening) return;
    const session = realtimeRef.current;
    session.startAudioCapture(props.stream);
    return () => {
      session.stopAudioCapture();
    };
  }, [props.listening, props.stream, realtime.status, realtimeRef]);
};

const useFeedbackMode = (
  realtime: RealtimeResult,
  feedbackMuted: boolean,
  systemPrompt: string,
): void => {
  const realtimeRef = useCurrentRealtime(realtime);
  useEffect(() => {
    if (realtime.status !== "connected") return;
    realtimeRef.current.sendEvent({
      config: makeSessionConfig(systemPrompt, feedbackMuted),
      type: "session-update",
    });
    if (feedbackMuted) realtimeRef.current.stopPlayback();
  }, [feedbackMuted, realtime.status, realtimeRef, systemPrompt]);
};

export default function GatewayRealtimeSession(
  props: GatewayRealtimeSessionProps,
) {
  const callbacks = useCallbackRef(props);
  const seenInputItems = useRef(new Set<string>());
  const model = useMemo(() => gateway.experimental_realtime(modelId), []);
  const tokenUrl = useMemo(() => setupDataUrl(props.setup), [props.setup]);
  const sessionConfig = useMemo(
    () => makeSessionConfig(props.systemPrompt, props.feedbackMuted),
    [props.feedbackMuted, props.systemPrompt],
  );
  const realtime = useRealtime({
    api: { token: tokenUrl },
    maxEvents: maximumRealtimeEvents,
    model,
    onError: () => {
      callbacks.current.onError();
    },
    onEvent: (event) => {
      if (
        event.type === "input-transcription-completed" &&
        !seenInputItems.current.has(event.itemId)
      ) {
        seenInputItems.current.add(event.itemId);
        callbacks.current.onInputTranscript(event.transcript);
      }
    },
    sampleRate: 24_000,
    sessionConfig,
  });
  useConnection(realtime);
  useProjections(realtime, callbacks);
  useRetentionGuard(realtime, callbacks);
  useAudioCapture(realtime, props);
  useFeedbackMode(realtime, props.feedbackMuted, props.systemPrompt);
  return null;
}
