import {
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";

import { gateway } from "@ai-sdk/gateway";
import { Effect } from "effect";

import type {
  GatewayRealtimeSessionProps,
  RealtimeTranscriptEntry,
} from "./gateway-realtime-session.types";
import { makeRealtimeConnectionSupervisor } from "./realtime-connection-supervisor";
import {
  type RealtimeSdkSession,
  RealtimeSdkSessionFactory,
} from "./realtime-sdk-session";
import { VoiceHealthStatus } from "./voice-health-status";

const modelId = "openai/gpt-realtime-2";
const maximumRealtimeEvents = 32;
const maximumRealtimeMessages = 64;
const maximumTranscriptCharacters = 64 * 1024;
const maximumTranscriptEntryCharacters = 16 * 1024;

const makeSessionConfig = (
  props: Pick<
    GatewayRealtimeSessionProps,
    "feedbackMuted" | "orchestratorContext"
  >,
) => ({
  inputAudioTranscription: {},
  instructions: props.orchestratorContext.systemPrompt,
  outputAudioTranscription: {},
  outputModalities: (props.feedbackMuted ? ["text"] : ["audio"]) as (
    "audio" | "text"
  )[],
  tools: props.orchestratorContext.tools.map((tool) => ({
    description: tool.description,
    name: tool.name,
    parameters: tool.parameters,
    type: tool.type,
  })),
  turnDetection: { type: "server-vad" as const },
  voice: "alloy",
});

type RealtimeConnectionSupervisor = ReturnType<
  typeof makeRealtimeConnectionSupervisor<RealtimeSdkSession>
>;
type CallbackRef = RefObject<
  Pick<
    GatewayRealtimeSessionProps,
    "onError" | "onStatus" | "onToolResult" | "onTranscript"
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
  messages: ReturnType<RealtimeSdkSession["getSnapshot"]>["messages"],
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
    onStatus: props.onStatus,
    onToolResult: props.onToolResult,
    onTranscript: props.onTranscript,
  });
  useEffect(() => {
    callbacks.current = {
      onError: props.onError,
      onStatus: props.onStatus,
      onToolResult: props.onToolResult,
      onTranscript: props.onTranscript,
    };
  }, [props.onError, props.onStatus, props.onToolResult, props.onTranscript]);
  return callbacks;
};

const useCurrentSession = (
  supervisor: RealtimeConnectionSupervisor,
): RealtimeSdkSession | undefined =>
  useSyncExternalStore(
    supervisor.subscribe,
    supervisor.getCurrent,
    supervisor.getCurrent,
  );

const activateConnection = (
  props: Pick<
    GatewayRealtimeSessionProps,
    "captureManagedVoice" | "orchestrator" | "orchestratorContext"
  >,
  callbacks: CallbackRef,
  connection: {
    readonly model: ReturnType<typeof gateway.experimental_realtime>;
    readonly sessionConfig: ReturnType<typeof makeSessionConfig>;
    readonly supervisor: RealtimeConnectionSupervisor;
    readonly tokenUrl: string;
  },
) => {
  const { model, sessionConfig, supervisor, tokenUrl } = connection;
  const { captureManagedVoice, orchestrator, orchestratorContext } = props;
  const managedVoice = captureManagedVoice?.(orchestratorContext);
  const makeSession = ({ onSdkError }: { readonly onSdkError: () => void }) =>
    makeActivationSession({
      callbacks,
      managedVoice,
      model,
      onSdkError,
      orchestrator,
      scopeId: orchestratorContext.scope.id,
      sessionConfig,
      supervisor,
      tokenUrl,
    });
  return admitConnection({ callbacks, makeSession, managedVoice, supervisor });
};

type ActivationSessionInput = {
  readonly callbacks: CallbackRef;
  readonly managedVoice?: ReturnType<
    NonNullable<GatewayRealtimeSessionProps["captureManagedVoice"]>
  >;
  readonly model: ReturnType<typeof gateway.experimental_realtime>;
  readonly onSdkError: () => void;
  readonly orchestrator: GatewayRealtimeSessionProps["orchestrator"];
  readonly scopeId: string;
  readonly sessionConfig: ReturnType<typeof makeSessionConfig>;
  readonly supervisor: RealtimeConnectionSupervisor;
  readonly tokenUrl: string;
};

const makeActivationSession = (input: ActivationSessionInput) => {
  const {
    callbacks,
    managedVoice,
    model,
    onSdkError,
    orchestrator,
    scopeId,
    sessionConfig,
    supervisor,
    tokenUrl,
  } = input;
  return Effect.gen(function* () {
    const factory = yield* RealtimeSdkSessionFactory;
    const session: RealtimeSdkSession = yield* factory.make({
      api: { token: tokenUrl },
      maxEvents: maximumRealtimeEvents,
      model,
      onError: onSdkError,
      onToolCall: (toolCall) => {
        if (managedVoice !== undefined) return managedVoice(toolCall);
        return orchestrator.call(scopeId, toolCall).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (supervisor.getCurrent() === session)
                callbacks.current.onToolResult(result);
            }),
          ),
          Effect.map((result) => result.modelResult),
        );
      },
      sampleRate: 24_000,
      sessionConfig,
    });
    return session;
  }).pipe(Effect.provide(RealtimeSdkSessionFactory.layer));
};

const admitConnection = (input: {
  readonly callbacks: CallbackRef;
  readonly makeSession: Parameters<
    RealtimeConnectionSupervisor["activate"]
  >[0]["makeSession"];
  readonly managedVoice?: { readonly revoke: () => void };
  readonly supervisor: RealtimeConnectionSupervisor;
}) => {
  const deactivate = input.supervisor.activate({
    makeSession: input.makeSession,
    onError: () => {
      input.callbacks.current.onError(
        input.supervisor.getCurrent()?.getErrorDiagnostic(),
      );
    },
    onTerminalError: () => {
      input.callbacks.current.onStatus("error");
    },
  });
  return () => {
    input.managedVoice?.revoke();
    deactivate();
  };
};

const useInitialSessionConfig = (
  orchestratorContext: GatewayRealtimeSessionProps["orchestratorContext"],
) =>
  useMemo(
    () => makeSessionConfig({ feedbackMuted: true, orchestratorContext }),
    [orchestratorContext],
  );

const useConnection = (
  props: GatewayRealtimeSessionProps,
  callbacks: CallbackRef,
  supervisor: RealtimeConnectionSupervisor,
): void => {
  const model = useMemo(() => gateway.experimental_realtime(modelId), []);
  const tokenUrl = useMemo(() => setupDataUrl(props.setup), [props.setup]);
  const sessionConfig = useInitialSessionConfig(props.orchestratorContext);

  const { captureManagedVoice, orchestrator, orchestratorContext } = props;
  useEffect(
    () =>
      activateConnection(
        { captureManagedVoice, orchestrator, orchestratorContext },
        callbacks,
        { model, sessionConfig, supervisor, tokenUrl },
      ),
    [
      callbacks,
      model,
      captureManagedVoice,
      orchestrator,
      orchestratorContext,
      sessionConfig,
      supervisor,
      tokenUrl,
    ],
  );
};

const emptySnapshot = (): undefined => undefined;
const emptyCleanup = (): void => {
  // No subscription exists before activation admission.
};
const emptySubscribe = () => emptyCleanup;

type SessionView = {
  readonly callbacks: CallbackRef;
  readonly session?: RealtimeSdkSession;
  readonly snapshot?: ReturnType<RealtimeSdkSession["getSnapshot"]>;
  readonly supervisor: RealtimeConnectionSupervisor;
};

const useProjections = (
  session: RealtimeSdkSession | undefined,
  callbacks: CallbackRef,
  supervisor: RealtimeConnectionSupervisor,
): ReturnType<RealtimeSdkSession["getSnapshot"]> | undefined => {
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? emptySubscribe,
    session?.getSnapshot ?? emptySnapshot,
    session?.getSnapshot ?? emptySnapshot,
  );
  const status = snapshot?.status;
  const messages = snapshot?.messages;
  useEffect(() => {
    if (
      session === undefined ||
      supervisor.getCurrent() !== session ||
      status === undefined ||
      status === "error"
    )
      return;
    callbacks.current.onStatus(status);
  }, [callbacks, session, status, supervisor]);
  useTranscriptProjection({ callbacks, session, supervisor }, messages);
  return snapshot;
};

const useTranscriptProjection = (
  { callbacks, session, supervisor }: SessionView,
  messages:
    ReturnType<RealtimeSdkSession["getSnapshot"]>["messages"] | undefined,
): void => {
  useEffect(() => {
    if (
      session !== undefined &&
      supervisor.getCurrent() === session &&
      messages !== undefined
    )
      callbacks.current.onTranscript(transcriptEntries(messages));
  }, [callbacks, session, messages, supervisor]);
};

const useRetentionGuard = ({
  callbacks,
  session,
  snapshot,
  supervisor,
}: SessionView): void => {
  const trippedSession = useRef<RealtimeSdkSession | undefined>(undefined);
  useEffect(() => {
    if (
      session === undefined ||
      supervisor.getCurrent() !== session ||
      snapshot === undefined
    )
      return;
    const characters = snapshot.messages.reduce(
      (total, message) => total + messageText(message).length,
      0,
    );
    if (
      trippedSession.current === session ||
      (snapshot.messages.length <= maximumRealtimeMessages &&
        characters <= maximumTranscriptCharacters)
    )
      return;
    trippedSession.current = session;
    session.disconnect();
    callbacks.current.onError();
  }, [callbacks, session, snapshot, supervisor]);
};

const mediaStreamFrom = (value: unknown): MediaStream | undefined =>
  value !== null &&
  typeof value === "object" &&
  typeof Reflect.get(value, "getTracks") === "function"
    ? (value as MediaStream)
    : undefined;

const useAudioCapture = (
  { callbacks, session, snapshot, supervisor }: SessionView,
  props: Pick<GatewayRealtimeSessionProps, "listening" | "stream">,
): void => {
  const status = snapshot?.status;
  useEffect(() => {
    if (
      session === undefined ||
      supervisor.getCurrent() !== session ||
      status !== "connected" ||
      !props.listening
    )
      return;
    const stream = mediaStreamFrom(props.stream);
    if (stream === undefined) {
      callbacks.current.onError();
      return;
    }
    session.startAudioCapture(stream);
    return () => {
      session.stopAudioCapture();
    };
  }, [callbacks, props.listening, props.stream, session, status, supervisor]);
};

const useFeedbackMode = (
  { session, snapshot, supervisor }: SessionView,
  props: Pick<
    GatewayRealtimeSessionProps,
    "feedbackMuted" | "orchestratorContext"
  >,
): void => {
  const status = snapshot?.status;
  useEffect(() => {
    if (
      session === undefined ||
      supervisor.getCurrent() !== session ||
      status !== "connected"
    )
      return;
    session.sendSessionUpdate({
      config: makeSessionConfig(props),
      type: "session-update",
    });
    if (props.feedbackMuted) session.stopPlayback();
  }, [props, session, status, supervisor]);
};

export default function GatewayRealtimeSession(
  props: GatewayRealtimeSessionProps,
) {
  const callbacks = useCallbackRef(props);
  const supervisor = useMemo(
    () => makeRealtimeConnectionSupervisor<RealtimeSdkSession>(),
    [],
  );
  useConnection(props, callbacks, supervisor);
  const session = useCurrentSession(supervisor);
  const snapshot = useProjections(session, callbacks, supervisor);
  const view = { callbacks, session, snapshot, supervisor };
  useRetentionGuard(view);
  useAudioCapture(view, props);
  useFeedbackMode(view, props);
  return <VoiceHealthStatus health={session?.getHealthSnapshot()} />;
}
