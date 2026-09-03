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
  makeVoicePiRelayRecoveryRegistry,
  type RealtimeSetup,
  SingleSessionClientError,
  type SingleSessionPlatform,
  validateVoiceProposal,
  type VoicePiRelayConfirmation,
  VoicePiRelayError,
  type VoicePiRelayRecoveryRecord,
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

const useProposalAdmission = () => {
  const admissionRef = useRef<string | undefined>(undefined);
  const release = useCallback((commandId: string) => {
    if (admissionRef.current === commandId) admissionRef.current = undefined;
  }, []);
  const reset = useCallback(() => {
    admissionRef.current = undefined;
  }, []);
  const tryAdmit = useCallback((commandId: string): boolean => {
    if (admissionRef.current !== undefined) return false;
    admissionRef.current = commandId;
    return true;
  }, []);
  return useMemo(
    () => ({ release, reset, tryAdmit }),
    [release, reset, tryAdmit],
  );
};

const useProposalState = () => {
  const [state, dispatch] = useReducer(
    voiceCockpitReducer,
    initialVoiceCockpitState,
  );
  const admission = useProposalAdmission();
  return { admission, dispatch, state };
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

type ProposalControls = ReturnType<typeof useProposalState> & {
  readonly stage: (body: string, source: ProposalSource) => void;
};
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

const relayRecoveries = makeVoicePiRelayRecoveryRegistry();

type StageProposalInput = {
  readonly admission: ReturnType<typeof useProposalAdmission>;
  readonly dispatch: Dispatch<VoiceCockpitAction>;
  readonly platform: SingleSessionPlatform;
  readonly scope?: WorkspaceScope;
  readonly scopeGuard: ScopeGuard;
};

const dispatchCurrentFailure = (
  input: StageProposalInput,
  scopeToken: symbol,
  message: string,
): void => {
  if (input.scopeGuard.isCurrent(scopeToken))
    input.dispatch({ message, type: "failed" });
};

const requestRelayPreview = (
  input: StageProposalInput & { readonly scope: WorkspaceScope },
  proposal: { readonly body: string; readonly commandId: string },
  scopeToken: symbol,
): void => {
  void Effect.runPromise(
    input.platform.piRelay.preview({ ...proposal, scope: input.scope }),
  ).then(
    (confirmation) => {
      if (input.scopeGuard.isCurrent(scopeToken))
        input.dispatch({
          commandId: proposal.commandId,
          confirmation,
          type: "previewed",
        });
    },
    (error: unknown) => {
      if (input.scopeGuard.isCurrent(scopeToken))
        input.dispatch({
          commandId: proposal.commandId,
          message: publicRelayError(error),
          type: "failed",
        });
    },
  );
};

const admitProposal = (
  input: StageProposalInput,
  commandId: string,
): boolean => {
  if (
    (input.scope !== undefined &&
      relayRecoveries.get(input.scope).record !== undefined) ||
    !input.admission.tryAdmit(commandId)
  ) {
    input.dispatch({
      message:
        "Finish the current Pi relay recovery before proposing another message.",
      type: "failed",
    });
    return false;
  }
  return true;
};

const stageValidProposal = (
  input: StageProposalInput,
  proposal: {
    readonly body: string;
    readonly commandId: string;
    readonly source: ProposalSource;
  },
  scopeToken: symbol,
): void => {
  if (!input.scopeGuard.isCurrent(scopeToken)) return;
  if (!admitProposal(input, proposal.commandId)) return;
  input.dispatch({ proposal, type: "stage" });
  if (input.scope === undefined) {
    dispatchCurrentFailure(
      input,
      scopeToken,
      "Workspace authority is unavailable.",
    );
    return;
  }
  requestRelayPreview({ ...input, scope: input.scope }, proposal, scopeToken);
};

const stageProposal = (
  input: StageProposalInput,
  body: string,
  source: ProposalSource,
): void => {
  const proposal = { body, commandId: nextRelayCommandId(), source };
  const scopeToken = input.scopeGuard.capture();
  void Effect.runPromise(validateVoiceProposal({ body })).then(
    () => {
      stageValidProposal(input, proposal, scopeToken);
    },
    () => {
      dispatchCurrentFailure(
        input,
        scopeToken,
        "Enter a non-empty message within the 4 KiB limit.",
      );
    },
  );
};

const useStageProposal = (input: StageProposalInput) =>
  useCallback(
    (body: string, source: ProposalSource) => {
      stageProposal(input, body, source);
    },
    [input],
  );

type RelaySettlementInput = RelayConfirmationInput & {
  readonly confirmation: VoicePiRelayConfirmation;
  readonly recoveryScope: WorkspaceScope;
  readonly relayAttempt: RefObject<string | undefined>;
  readonly scopeToken: symbol;
};

const handleRelayFailure = (
  input: RelaySettlementInput,
  error: unknown,
): void => {
  if (
    error instanceof VoicePiRelayError &&
    (error.reason === "cancelled" || error.reason === "stale")
  )
    relayRecoveries.remove(input.recoveryScope, input.confirmation.commandId);
  if (input.scopeGuard.isCurrent(input.scopeToken))
    input.proposal.dispatch({
      commandId: input.confirmation.commandId,
      message: publicRelayError(error),
      type: "failed",
    });
};

const settleRelay = (input: RelaySettlementInput): void => {
  void Effect.runPromise(input.platform.piRelay.relay(input.confirmation))
    .then(
      () => {
        relayRecoveries.remove(
          input.recoveryScope,
          input.confirmation.commandId,
        );
        if (input.scopeGuard.isCurrent(input.scopeToken)) {
          input.proposal.admission.release(input.confirmation.commandId);
          input.proposal.dispatch({ type: "acknowledged" });
        }
      },
      (error: unknown) => {
        handleRelayFailure(input, error);
      },
    )
    .finally(() => {
      if (input.relayAttempt.current === input.confirmation.commandId)
        input.relayAttempt.current = undefined;
    });
};

type RestoreRecoveryInput = RelayConfirmationInput & {
  readonly record: VoicePiRelayRecoveryRecord;
  readonly recoveryScope: WorkspaceScope;
  readonly relayAttempt: RefObject<string | undefined>;
  readonly scopeToken: symbol;
};

type RelayRecoveryState =
  | "acknowledged"
  | "dispatching"
  | "expired"
  | "outcome-unknown"
  | "prepared"
  | "previewed";

const restorePendingRecovery = (input: RestoreRecoveryInput): void => {
  const { confirmation, source } = input.record;
  input.proposal.dispatch({
    proposal: {
      body: confirmation.body,
      commandId: confirmation.commandId,
      source,
    },
    type: "stage",
  });
  input.proposal.dispatch({
    commandId: confirmation.commandId,
    confirmation,
    type: "previewed",
  });
};

const retryRecoveredRelay = (input: RestoreRecoveryInput): void => {
  const { confirmation } = input.record;
  input.relayAttempt.current = confirmation.commandId;
  input.proposal.dispatch({
    commandId: confirmation.commandId,
    type: "begin-relay",
  });
  settleRelay({ ...input, confirmation });
};

const recoveredFailureMessage = (state: RelayRecoveryState): string =>
  state === "outcome-unknown" || state === "dispatching"
    ? "Pi delivery is uncertain. This exact message will not be replayed."
    : "The relay preview expired. Review the message again.";

const restoreRecovery = (
  input: RestoreRecoveryInput,
  state: RelayRecoveryState,
): void => {
  if (!input.scopeGuard.isCurrent(input.scopeToken)) return;
  if (state === "acknowledged") {
    input.proposal.admission.release(input.record.confirmation.commandId);
    relayRecoveries.remove(
      input.recoveryScope,
      input.record.confirmation.commandId,
    );
    input.proposal.dispatch({ type: "acknowledged" });
    return;
  }
  restorePendingRecovery(input);
  if (state === "prepared" || state === "previewed") {
    retryRecoveredRelay(input);
    return;
  }
  if (state === "expired")
    relayRecoveries.remove(
      input.recoveryScope,
      input.record.confirmation.commandId,
    );
  input.proposal.dispatch({
    commandId: input.record.confirmation.commandId,
    message: recoveredFailureMessage(state),
    type: "failed",
  });
};

const reconcileRecovery = (input: RestoreRecoveryInput): void => {
  void Effect.runPromise(
    input.platform.piRelay.reconcile(input.record.confirmation.commandId),
  ).then(
    (result) => {
      restoreRecovery(input, result.state);
    },
    (error: unknown) => {
      if (input.scopeGuard.isCurrent(input.scopeToken)) {
        restorePendingRecovery(input);
        input.proposal.dispatch({
          commandId: input.record.confirmation.commandId,
          message: publicRelayError(error),
          type: "failed",
        });
      }
    },
  );
};

const useRelayRecovery = (
  input: RelayConfirmationInput,
  relayAttempt: RefObject<string | undefined>,
): void => {
  const recoveredScopeToken = useRef<symbol | undefined>(undefined);
  useEffect(() => {
    if (
      input.scope === undefined ||
      input.platform.sessionAvailability !== "desktop-local"
    )
      return;
    const scopeToken = input.scopeGuard.capture();
    if (recoveredScopeToken.current === scopeToken) return;
    recoveredScopeToken.current = scopeToken;
    const { record } = relayRecoveries.get(input.scope);
    if (
      record !== undefined &&
      input.proposal.admission.tryAdmit(record.confirmation.commandId)
    ) {
      reconcileRecovery({
        ...input,
        record,
        recoveryScope: input.scope,
        relayAttempt,
        scopeToken,
      });
    }
  }, [input, relayAttempt]);
};

const relayAdmission = (
  input: RelayConfirmationInput,
  relayAttempt: RefObject<string | undefined>,
): undefined | VoicePiRelayRecoveryRecord => {
  const pending = input.proposal.state.pending;
  return pending?.confirmation === undefined ||
    input.proposal.state.relaying ||
    relayAttempt.current !== undefined ||
    input.scope === undefined ||
    input.platform.sessionAvailability !== "desktop-local"
    ? undefined
    : { confirmation: pending.confirmation, source: pending.source };
};

const confirmRelay = (
  input: RelayConfirmationInput,
  relayAttempt: RefObject<string | undefined>,
): void => {
  const admission = relayAdmission(input, relayAttempt);
  if (admission === undefined || input.scope === undefined) return;
  const { confirmation } = admission;
  if (!relayRecoveries.put(input.scope, admission)) {
    input.proposal.dispatch({
      commandId: confirmation.commandId,
      message: "Pi relay recovery capacity is exhausted.",
      type: "failed",
    });
    return;
  }
  relayAttempt.current = confirmation.commandId;
  input.proposal.dispatch({
    commandId: confirmation.commandId,
    type: "begin-relay",
  });
  settleRelay({
    ...input,
    confirmation,
    recoveryScope: input.scope,
    relayAttempt,
    scopeToken: input.scopeGuard.capture(),
  });
};

const useRelayConfirmation = (input: RelayConfirmationInput) => {
  const relayAttempt = useRef<string | undefined>(undefined);
  useRelayRecovery(input, relayAttempt);
  return () => {
    confirmRelay(input, relayAttempt);
  };
};

type VoiceActionInput = RelayConfirmationInput & {
  readonly ownedStream: OwnedStream;
  readonly realtime: RealtimeControls;
};

const cancelPendingRelay = (input: RelayConfirmationInput): void => {
  const commandId = input.proposal.state.pending?.commandId;
  const recovery =
    input.scope === undefined
      ? undefined
      : relayRecoveries.get(input.scope).record;
  if (recovery?.confirmation.commandId === commandId) {
    input.proposal.dispatch({
      message: "Resolve the admitted Pi relay before dismissing it.",
      type: "failed",
    });
    return;
  }
  if (!input.proposal.state.relaying && commandId !== undefined)
    input.proposal.admission.release(commandId);
  input.proposal.dispatch({ type: "cancel" });
};

const useVoiceActions = (input: VoiceActionInput) => ({
  cancelPending: () => {
    cancelPendingRelay(input);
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
  admission: ReturnType<typeof useProposalAdmission>,
  dispatch: Dispatch<VoiceCockpitAction>,
): ScopeGuard => {
  const currentToken = useRef(Symbol(scopeKey));
  const previousScopeKey = useRef(scopeKey);
  useLayoutEffect(() => {
    currentToken.current = Symbol(scopeKey);
    if (previousScopeKey.current !== scopeKey) {
      previousScopeKey.current = scopeKey;
      admission.reset();
      dispatch({ type: "reset" });
    }
    return () => {
      currentToken.current = Symbol("unmounted");
    };
  }, [admission, dispatch, scopeKey]);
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
  const proposalState = useProposalState();
  const scopeGuard = useScopeGuard(
    scopeKey,
    proposalState.admission,
    proposalState.dispatch,
  );
  const stage = useStageProposal({
    admission: proposalState.admission,
    dispatch: proposalState.dispatch,
    platform,
    scope,
    scopeGuard,
  });
  const proposal: ProposalControls = { ...proposalState, stage };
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
