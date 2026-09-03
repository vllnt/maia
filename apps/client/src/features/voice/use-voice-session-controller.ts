import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";

import {
  type RealtimeSetup,
  SingleSessionClientError,
  type SingleSessionPlatform,
  validateVoiceProposal,
} from "@maiaos/client-core/single-session";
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

export type RealtimeStatus =
  "connected" | "connecting" | "disconnected" | "error";

export type VoiceSessionController = {
  readonly cancelPending: () => void;
  readonly feedbackMuted: boolean;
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
  const isActive = useCallback(() => activeRef.current, []);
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
  const stop = useCallback(() => {
    stopStream(streamRef.current);
  }, []);
  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      stopStream(streamRef.current);
    };
  }, []);
  return { isActive, replace, stop, stream };
};

type ProposalControls = ReturnType<typeof useProposalState>;
type OwnedStream = ReturnType<typeof useOwnedStream>;

type StartRealtimeInput = {
  readonly dispatch: Dispatch<VoiceCockpitAction>;
  readonly isActive: OwnedStream["isActive"];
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
  if (!input.isActive()) return undefined;
  input.setSetup(setup);
  input.setSessionGeneration((generation) => generation + 1);
  input.setRealtimeStatus("connecting");
  return setup;
};

const startRealtimeVoice = async (input: StartRealtimeInput): Promise<void> => {
  if (input.platform.realtimeAvailability !== "desktop-local") {
    input.dispatch({
      message: "Realtime voice is available only in Maia Desktop.",
      type: "failed",
    });
    return;
  }
  input.setStarting(true);
  let stream: MediaStream | undefined;
  try {
    stream = await requestMicrophone();
    if (!input.replaceStream(stream)) return;
    if ((await issueSetup(input)) === undefined || !input.isActive()) return;
    input.setListening(true);
  } catch (error) {
    stopStream(stream);
    if (input.isActive())
      input.dispatch({ message: publicVoiceError(error), type: "failed" });
  } finally {
    if (input.isActive()) input.setStarting(false);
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

const useRealtimeVoice = (
  platform: SingleSessionPlatform,
  dispatch: Dispatch<VoiceCockpitAction>,
  ownedStream: OwnedStream,
) => {
  const state = useRealtimeState();
  const start = useCallback(
    () =>
      startRealtimeVoice({
        ...state,
        dispatch,
        isActive: ownedStream.isActive,
        platform,
        replaceStream: ownedStream.replace,
      }),
    [dispatch, ownedStream.isActive, ownedStream.replace, platform, state],
  );
  return { ...state, start };
};

type RealtimeControls = ReturnType<typeof useRealtimeVoice>;

const reportRealtimeError = (
  proposal: ProposalControls,
  realtime: RealtimeControls,
  ownedStream: OwnedStream,
): void => {
  realtime.setListening(false);
  realtime.setSetup(undefined);
  ownedStream.stop();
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
    ownedStream.stop();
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
        ownedStream.stop();
      }
    },
    [ownedStream, realtime],
  );
};

const useVoiceActions = (
  proposal: ProposalControls,
  realtime: RealtimeControls,
  ownedStream: OwnedStream,
) => ({
  cancelPending: () => {
    proposal.dispatch({ type: "cancel" });
  },
  reportRealtimeError: () => {
    reportRealtimeError(proposal, realtime, ownedStream);
  },
  reviewDraft: () => {
    proposal.stage(proposal.state.draft, "text");
  },
  stageVoiceTranscript: (text: string) => {
    proposal.stage(text, "voice");
  },
  toggleFeedback: () => {
    realtime.setFeedbackMuted((muted: boolean) => !muted);
  },
  toggleMicrophone: () => {
    toggleMicrophone(realtime, ownedStream);
  },
});

export const useVoiceSessionController = (): VoiceSessionController => {
  const platform = useSingleSessionClient();
  const proposal = useProposalState();
  const ownedStream = useOwnedStream();
  const realtime = useRealtimeVoice(platform, proposal.dispatch, ownedStream);
  const actions = useVoiceActions(proposal, realtime, ownedStream);
  const handleRealtimeStatus = useRealtimeStatusHandler(realtime, ownedStream);
  return {
    ...actions,
    feedbackMuted: realtime.feedbackMuted,
    handleRealtimeStatus,
    listening: realtime.listening,
    realtimeStatus: realtime.realtimeStatus,
    realtimeTranscript: realtime.realtimeTranscript,
    sessionAvailability: platform.sessionAvailability,
    sessionGeneration: realtime.sessionGeneration,
    setDraft: (draft) => {
      proposal.dispatch({ draft, type: "edit-draft" });
    },
    setRealtimeTranscript: realtime.setRealtimeTranscript,
    setup: realtime.setup,
    starting: realtime.starting,
    state: proposal.state,
    stream: ownedStream.stream,
  };
};
