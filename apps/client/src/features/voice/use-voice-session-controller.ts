import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import {
  type RealtimeSetup,
  SingleSessionClientError,
  type SingleSessionPlatform,
  validateVoiceProposal,
  VoicePiRelayError,
} from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { Effect } from "effect";

import type { RealtimeTranscriptEntry } from "./gateway-realtime-session.types";
import { useSingleSessionClient } from "./single-session-client-provider";
import {
  initialVoiceCockpitState,
  type ProposalSource,
  type VoiceCockpitAction,
  voiceCockpitReducer,
  type VoiceCockpitState,
} from "./voice-cockpit-model";
import {
  guardVoiceSessionCallback,
  isCurrentVoiceSessionGeneration,
  type VoiceSessionGeneration,
} from "./voice-session-generation";

export type RealtimeStatus =
  "connected" | "connecting" | "disconnected" | "error";

export type VoiceSessionController = {
  readonly cancelPending: () => void;
  readonly confirmPending: () => void;
  readonly feedbackMuted: boolean;
  readonly guardRealtimeCallback: <TArguments extends readonly unknown[]>(
    callback: (...arguments_: TArguments) => void,
  ) => (...arguments_: TArguments) => void;
  readonly handleRealtimeStatus: (status: RealtimeStatus) => void;
  readonly listening: boolean;
  readonly realtimeStatus: RealtimeStatus;
  readonly realtimeTranscript: readonly RealtimeTranscriptEntry[];
  readonly reportRealtimeError: () => void;
  readonly reviewDraft: () => void;
  readonly sessionAvailability: SingleSessionPlatform["sessionAvailability"];
  readonly sessionGeneration: number;
  readonly setDraft: (draft: string) => void;
  readonly setRealtimeTranscript: (
    entries: readonly RealtimeTranscriptEntry[],
  ) => void;
  readonly setup?: RealtimeSetup;
  readonly stageVoiceTranscript: (text: string) => void;
  readonly starting: boolean;
  readonly state: VoiceCockpitState;
  readonly stream?: MediaStream;
  readonly toggleFeedback: () => void;
  readonly toggleMicrophone: () => void;
};

const stopStream = (stream: MediaStream | undefined): void => {
  stream?.getTracks().forEach((track) => {
    track.stop();
  });
};

const requestMicrophone = async (): Promise<MediaStream> => {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  if (mediaDevices === undefined)
    throw new Error("Microphone capture is unavailable.");
  return mediaDevices.getUserMedia({
    audio: {
      autoGainControl: true,
      echoCancellation: true,
      noiseSuppression: true,
    },
    video: false,
  });
};

const publicRelayError = (error: unknown): string => {
  if (error instanceof VoicePiRelayError) {
    switch (error.reason) {
      case "cancelled":
        return "The Pi relay was cancelled before delivery.";
      case "denied":
        return "The Pi relay request was denied.";
      case "outcome_unknown":
        return "Pi delivery is uncertain. Confirm again only to reconcile this exact message.";
      case "protocol_rejected":
        return "The Pi relay response was rejected.";
      case "stale":
        return "Workspace authority changed. Review the message again.";
      case "offline":
      case "unavailable":
        return "The authenticated Pi relay is unavailable.";
    }
  }
  return "The confirmed Pi relay request failed.";
};

const publicVoiceError = (error: unknown): string => {
  if (error instanceof SingleSessionClientError) {
    if (error.reason === "credential_unavailable")
      return "AI Gateway is not configured in the Desktop process.";
    if (error.reason === "saturated")
      return "Realtime voice is busy. Try again in a moment.";
  }
  return "Realtime voice is unavailable.";
};

const useStageProposal = (dispatch: Dispatch<VoiceCockpitAction>) =>
  useCallback(
    (body: string, source: ProposalSource) => {
      const proposal = { body, source } as const;
      void Effect.runPromise(validateVoiceProposal({ body })).then(
        () => {
          dispatch({ proposal, type: "stage" });
        },
        () => {
          dispatch({
            message: "Enter a non-empty message within the 4 KiB limit.",
            type: "failed",
          });
        },
      );
    },
    [dispatch],
  );

const useProposalState = () => {
  const [state, dispatch] = useReducer(
    voiceCockpitReducer,
    initialVoiceCockpitState,
  );
  const stage = useStageProposal(dispatch);
  return { dispatch, stage, state };
};

const useOwnedStream = () => {
  const [stream, setStream] = useState<MediaStream>();
  const activeRef = useRef(true);
  const streamRef = useRef<MediaStream | undefined>(undefined);
  const replace = useCallback((next: MediaStream): boolean => {
    if (!activeRef.current) {
      stopStream(next);
      return false;
    }
    stopStream(streamRef.current);
    streamRef.current = next;
    setStream(next);
    return true;
  }, []);
  const clear = useCallback(() => {
    stopStream(streamRef.current);
    streamRef.current = undefined;
    setStream(undefined);
  }, []);
  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      stopStream(streamRef.current);
      streamRef.current = undefined;
    };
  }, []);
  return { clear, replace, stream };
};

type ProposalControls = ReturnType<typeof useProposalState>;
type OwnedStream = ReturnType<typeof useOwnedStream>;

type StartRealtimeInput = {
  readonly dispatch: Dispatch<VoiceCockpitAction>;
  readonly generation: VoiceSessionGeneration;
  readonly isCurrentGeneration: (generation: VoiceSessionGeneration) => boolean;
  readonly platform: SingleSessionPlatform;
  readonly realtimeStatus: RealtimeStatus;
  readonly replaceStream: OwnedStream["replace"];
  readonly setListening: Dispatch<SetStateAction<boolean>>;
  readonly setRealtimeStatus: Dispatch<SetStateAction<RealtimeStatus>>;
  readonly setSessionGeneration: Dispatch<SetStateAction<number>>;
  readonly setSetup: Dispatch<SetStateAction<RealtimeSetup | undefined>>;
  readonly setStarting: Dispatch<SetStateAction<boolean>>;
  readonly setup?: RealtimeSetup;
};

const requiresRealtimeSetup = (input: StartRealtimeInput): boolean =>
  input.setup === undefined ||
  input.realtimeStatus === "disconnected" ||
  input.realtimeStatus === "error";

const issueSetup = async (
  input: StartRealtimeInput,
): Promise<RealtimeSetup | undefined> => {
  if (!requiresRealtimeSetup(input)) return input.setup;
  const setup = await Effect.runPromise(input.platform.realtimeToken.issue());
  return input.isCurrentGeneration(input.generation) ? setup : undefined;
};

const rejectUnavailableRealtime = (input: StartRealtimeInput): boolean => {
  if (input.platform.realtimeAvailability === "desktop-local") return false;
  input.dispatch({
    message: "Realtime voice is available only in Maia Desktop.",
    type: "failed",
  });
  return true;
};

const applyRealtimeSetup = (
  input: StartRealtimeInput,
  setup: RealtimeSetup,
): void => {
  if (setup === input.setup) return;
  input.setSetup(setup);
  input.setSessionGeneration((generation) => generation + 1);
  input.setRealtimeStatus("connecting");
};

const startRealtimeVoice = async (input: StartRealtimeInput): Promise<void> => {
  if (rejectUnavailableRealtime(input)) return;
  input.setStarting(true);
  let stream: MediaStream | undefined;
  try {
    stream = await requestMicrophone();
    if (!input.isCurrentGeneration(input.generation)) {
      stopStream(stream);
      return;
    }
    if (!input.replaceStream(stream)) return;
    const setup = await issueSetup(input);
    if (setup === undefined || !input.isCurrentGeneration(input.generation))
      return;
    applyRealtimeSetup(input, setup);
    input.setListening(true);
    input.setStarting(false);
  } catch (error) {
    stopStream(stream);
    if (input.isCurrentGeneration(input.generation))
      input.dispatch({ message: publicVoiceError(error), type: "failed" });
  } finally {
    if (input.isCurrentGeneration(input.generation)) input.setStarting(false);
  }
};

const useRealtimeState = () => {
  const [feedbackMuted, setFeedbackMuted] = useState(false);
  const [listening, setListening] = useState(false);
  const [realtimeStatus, setRealtimeStatus] =
    useState<RealtimeStatus>("disconnected");
  const [realtimeTranscript, setRealtimeTranscript] = useState<
    readonly RealtimeTranscriptEntry[]
  >([]);
  const [sessionGeneration, setSessionGeneration] = useState(0);
  const [setup, setSetup] = useState<RealtimeSetup>();
  const [starting, setStarting] = useState(false);
  return {
    feedbackMuted,
    listening,
    realtimeStatus,
    realtimeTranscript,
    sessionGeneration,
    setFeedbackMuted,
    setListening,
    setRealtimeStatus,
    setRealtimeTranscript,
    setSessionGeneration,
    setSetup,
    setStarting,
    setup,
    starting,
  };
};

const useVoiceGeneration = (scopeKey: string, realtime: number) => {
  const generation = useMemo<VoiceSessionGeneration>(
    () => ({ realtime, scopeKey }),
    [realtime, scopeKey],
  );
  const current = useRef<undefined | VoiceSessionGeneration>(generation);
  useLayoutEffect(() => {
    current.current = generation;
    return () => {
      current.current = undefined;
    };
  }, [generation]);
  const isCurrent = useCallback(
    (expected: VoiceSessionGeneration) =>
      isCurrentVoiceSessionGeneration(current.current, expected),
    [],
  );
  const guard = useCallback(
    <TArguments extends readonly unknown[]>(
      callback: (...arguments_: TArguments) => void,
    ) => guardVoiceSessionCallback(() => current.current, generation, callback),
    [generation],
  );
  return { generation, guard, isCurrent };
};

type RealtimeVoiceInput = {
  readonly dispatch: Dispatch<VoiceCockpitAction>;
  readonly ownedStream: OwnedStream;
  readonly platform: SingleSessionPlatform;
  readonly scopeKey: string;
};

const useRealtimeVoice = (input: RealtimeVoiceInput) => {
  const state = useRealtimeState();
  const lifecycle = useVoiceGeneration(input.scopeKey, state.sessionGeneration);
  const start = useCallback(
    () =>
      startRealtimeVoice({
        ...state,
        dispatch: input.dispatch,
        generation: lifecycle.generation,
        isCurrentGeneration: lifecycle.isCurrent,
        platform: input.platform,
        replaceStream: input.ownedStream.replace,
      }),
    [input, lifecycle, state],
  );
  return {
    ...state,
    guardRealtimeCallback: lifecycle.guard,
    start,
  };
};

type RealtimeControls = ReturnType<typeof useRealtimeVoice>;

const reportRealtimeError = (
  proposal: ProposalControls,
  realtime: RealtimeControls,
  ownedStream: OwnedStream,
): void => {
  realtime.setListening(false);
  realtime.setSetup(undefined);
  ownedStream.clear();
  realtime.setRealtimeStatus("error");
  proposal.dispatch({
    message: "Realtime voice disconnected safely.",
    type: "failed",
  });
};

const toggleMicrophone = (
  realtime: RealtimeControls,
  ownedStream: OwnedStream,
): void => {
  if (realtime.starting) return;
  if (realtime.listening) {
    realtime.setListening(false);
    ownedStream.clear();
  } else {
    void realtime.start();
  }
};

const useRealtimeStatusHandler = (
  realtime: RealtimeControls,
  ownedStream: OwnedStream,
) => {
  const previousStatus = useRef<RealtimeStatus>("disconnected");
  return useCallback(
    (status: RealtimeStatus) => {
      const closedAfterConnection =
        previousStatus.current === "connected" &&
        (status === "disconnected" || status === "error");
      previousStatus.current = status;
      realtime.setRealtimeStatus(status);
      if (closedAfterConnection) {
        realtime.setListening(false);
        realtime.setSetup(undefined);
        ownedStream.clear();
      }
    },
    [ownedStream, realtime],
  );
};

let relayCommandSequence = 0;
const nextRelayCommandId = (): string => {
  relayCommandSequence = (relayCommandSequence + 1) % 1_000_000_000;
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "");
  return `voice_relay_${random ?? `${Date.now().toString(36)}_${String(relayCommandSequence)}`}`;
};

type ScopeGuard = {
  readonly capture: () => symbol;
  readonly isCurrent: (token: symbol) => boolean;
};

type RelayConfirmationInput = {
  readonly platform: SingleSessionPlatform;
  readonly proposal: ProposalControls;
  readonly scope?: WorkspaceScope;
  readonly scopeGuard: ScopeGuard;
};

type RelaySettlementInput = RelayConfirmationInput & {
  readonly body: string;
  readonly commandId: string;
  readonly controller: AbortController;
  readonly relayAttempt: RefObject<AbortController | undefined>;
  readonly scope: WorkspaceScope;
  readonly scopeToken: symbol;
  readonly sessionId?: string;
};

const settleRelayFailure = (
  input: RelaySettlementInput,
  error: unknown,
): void => {
  if (!input.scopeGuard.isCurrent(input.scopeToken)) return;
  input.proposal.dispatch({
    message: publicRelayError(error),
    sessionId:
      error instanceof VoicePiRelayError ? error.sessionId : input.sessionId,
    type: "failed",
  });
};

const settleRelay = (input: RelaySettlementInput): void => {
  void Effect.runPromise(
    input.platform.piRelay.relay({
      body: input.body,
      commandId: input.commandId,
      scope: input.scope,
      sessionId: input.sessionId,
    }),
    { signal: input.controller.signal },
  )
    .then(
      () => {
        if (input.scopeGuard.isCurrent(input.scopeToken))
          input.proposal.dispatch({ type: "acknowledged" });
      },
      (error: unknown) => {
        settleRelayFailure(input, error);
      },
    )
    .finally(() => {
      if (input.relayAttempt.current === input.controller)
        input.relayAttempt.current = undefined;
    });
};

const relayAdmission = (
  input: RelayConfirmationInput,
  relayAttempt: RefObject<AbortController | undefined>,
) => {
  const pending = input.proposal.state.pending;
  return pending === undefined ||
    input.proposal.state.relaying ||
    relayAttempt.current !== undefined ||
    input.scope === undefined ||
    input.platform.sessionAvailability !== "desktop-local"
    ? undefined
    : {
        body: pending.body,
        commandId: pending.commandId ?? nextRelayCommandId(),
        scope: input.scope,
        sessionId: pending.sessionId,
      };
};

const useRelayConfirmation = (input: RelayConfirmationInput) => {
  const relayAttempt = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      relayAttempt.current?.abort();
      relayAttempt.current = undefined;
    },
    [input.scope?.key],
  );
  return () => {
    const admission = relayAdmission(input, relayAttempt);
    if (admission === undefined) return;
    const controller = new AbortController();
    relayAttempt.current = controller;
    input.proposal.dispatch({
      commandId: admission.commandId,
      type: "begin-relay",
    });
    settleRelay({
      ...input,
      ...admission,
      controller,
      relayAttempt,
      scopeToken: input.scopeGuard.capture(),
    });
  };
};

type VoiceActionInput = RelayConfirmationInput & {
  readonly ownedStream: OwnedStream;
  readonly realtime: RealtimeControls;
};

const useVoiceActions = (input: VoiceActionInput) => ({
  cancelPending: () => {
    input.proposal.dispatch({ type: "cancel" });
  },
  confirmPending: useRelayConfirmation(input),
  reportRealtimeError: () => {
    reportRealtimeError(input.proposal, input.realtime, input.ownedStream);
  },
  reviewDraft: () => {
    input.proposal.stage(input.proposal.state.draft, "text");
  },
  stageVoiceTranscript: (text: string) => {
    input.proposal.stage(text, "voice");
  },
  toggleFeedback: () => {
    input.realtime.setFeedbackMuted((muted: boolean) => !muted);
  },
  toggleMicrophone: () => {
    toggleMicrophone(input.realtime, input.ownedStream);
  },
});

type VoiceControllerProjectionInput = {
  readonly actions: ReturnType<typeof useVoiceActions>;
  readonly handleRealtimeStatus: VoiceSessionController["handleRealtimeStatus"];
  readonly ownedStream: OwnedStream;
  readonly platform: SingleSessionPlatform;
  readonly proposal: ProposalControls;
  readonly realtime: RealtimeControls;
};

const projectVoiceController = (
  input: VoiceControllerProjectionInput,
): VoiceSessionController => ({
  ...input.actions,
  feedbackMuted: input.realtime.feedbackMuted,
  guardRealtimeCallback: input.realtime.guardRealtimeCallback,
  handleRealtimeStatus: input.handleRealtimeStatus,
  listening: input.realtime.listening,
  realtimeStatus: input.realtime.realtimeStatus,
  realtimeTranscript: input.realtime.realtimeTranscript,
  sessionAvailability: input.platform.sessionAvailability,
  sessionGeneration: input.realtime.sessionGeneration,
  setDraft: (draft) => {
    input.proposal.dispatch({ draft, type: "edit-draft" });
  },
  setRealtimeTranscript: input.realtime.setRealtimeTranscript,
  setup: input.realtime.setup,
  starting: input.realtime.starting,
  state: input.proposal.state,
  stream: input.ownedStream.stream,
});

const useScopeGuard = (
  scopeKey: string,
  dispatch: Dispatch<VoiceCockpitAction>,
): ScopeGuard => {
  const currentToken = useRef(Symbol(scopeKey));
  const previousScopeKey = useRef(scopeKey);
  useLayoutEffect(() => {
    currentToken.current = Symbol(scopeKey);
    if (previousScopeKey.current !== scopeKey) {
      previousScopeKey.current = scopeKey;
      dispatch({ type: "reset" });
    }
    return () => {
      currentToken.current = Symbol("unmounted");
    };
  }, [dispatch, scopeKey]);
  return {
    capture: useCallback(() => currentToken.current, []),
    isCurrent: useCallback(
      (expected: symbol) => currentToken.current === expected,
      [],
    ),
  };
};

// The hook composes the independent proposal, relay, and realtime lifecycles.
// eslint-disable-next-line max-lines-per-function
export const useVoiceSessionController = (
  scope?: WorkspaceScope,
): VoiceSessionController => {
  const scopeKey = scope?.key ?? "workspace-context-unavailable";
  const platform = useSingleSessionClient();
  const proposal = useProposalState();
  const scopeGuard = useScopeGuard(scopeKey, proposal.dispatch);
  const ownedStream = useOwnedStream();
  const realtime = useRealtimeVoice({
    dispatch: proposal.dispatch,
    ownedStream,
    platform,
    scopeKey,
  });
  const actions = useVoiceActions({
    ownedStream,
    platform,
    proposal,
    realtime,
    scope,
    scopeGuard,
  });
  const handleRealtimeStatus = useRealtimeStatusHandler(realtime, ownedStream);
  return projectVoiceController({
    actions,
    handleRealtimeStatus,
    ownedStream,
    platform,
    proposal,
    realtime,
  });
};
