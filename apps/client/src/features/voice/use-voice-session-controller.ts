import {
  type Dispatch,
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
  type VoiceOrchestratorCallResult,
  type VoiceOrchestratorContext,
} from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { Effect, Fiber } from "effect";

import { runVoiceInputEffect } from "../../platform/platform-voice-input";

import type {
  RealtimeStatus,
  RealtimeTranscriptEntry,
} from "./gateway-realtime-session.types";
import {
  type RealtimePublicDiagnostic,
  realtimeRecoveryAction,
} from "./realtime-public-diagnostic";
import {
  advanceRealtimeStatus,
  type RealtimeStatusSnapshot,
} from "./realtime-status-history";
import { useSingleSessionClient } from "./single-session-client-provider";
import {
  initialVoiceCockpitState,
  type ProposalSource,
  type VoiceCockpitAction,
  voiceCockpitReducer,
  type VoiceCockpitState,
} from "./voice-cockpit-model";
import { VoiceInput, type VoiceInputCapture } from "./voice-input-capture";
import { stageVoiceOrchestratorResult } from "./voice-orchestrator-result";
import {
  confirmVoiceRelay,
  dismissPendingVoiceRelay,
  publicVoiceRelayError,
  reconcileVoiceRelayRecovery,
  type VoiceRelayAttempt,
  type VoiceRelayLifecycleInput,
  type VoiceRelayScopeGuard,
} from "./voice-relay-recovery";
import {
  guardVoiceSessionCallback,
  isCurrentVoiceSessionGeneration,
  type VoiceSessionGeneration,
} from "./voice-session-generation";
import { withVoiceStartupDiagnostic } from "./voice-startup-error";
import { observeVoiceStartup } from "./voice-startup-health";

export type VoiceSessionController = {
  readonly cancelPending: () => void;
  readonly confirmPending: () => void;
  readonly feedbackMuted: boolean;
  readonly guardRealtimeCallback: <TArguments extends readonly unknown[]>(
    callback: (...arguments_: TArguments) => void,
  ) => (...arguments_: TArguments) => void;
  readonly handleRealtimeStatus: (status: RealtimeStatus) => void;
  readonly listening: boolean;
  readonly orchestratorContext?: VoiceOrchestratorContext;
  readonly platform: SingleSessionPlatform;
  readonly realtimeStatus: RealtimeStatus;
  readonly realtimeTranscript: readonly RealtimeTranscriptEntry[];
  readonly reportRealtimeError: (diagnostic?: RealtimePublicDiagnostic) => void;
  readonly reviewDraft: () => void;
  readonly sessionAvailability: SingleSessionPlatform["sessionAvailability"];
  readonly sessionGeneration: number;
  readonly setDraft: (draft: string) => void;
  readonly setRealtimeTranscript: (
    entries: readonly RealtimeTranscriptEntry[],
  ) => void;
  readonly setup?: RealtimeSetup;
  readonly stageToolResult: (result: VoiceOrchestratorCallResult) => void;
  readonly starting: boolean;
  readonly state: VoiceCockpitState;
  readonly stream?: unknown;
  readonly toggleFeedback: () => void;
  readonly toggleMicrophone: () => void;
};

const releaseVoiceInput = (capture: undefined | VoiceInputCapture): void => {
  if (capture !== undefined) Effect.runSync(capture.release);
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
  const [stream, setStream] = useState<unknown>();
  const activeRef = useRef(true);
  const captureRef = useRef<undefined | VoiceInputCapture>(undefined);
  const replace = useCallback((next: VoiceInputCapture): boolean => {
    if (!activeRef.current) {
      releaseVoiceInput(next);
      return false;
    }
    releaseVoiceInput(captureRef.current);
    captureRef.current = next;
    setStream(next.stream);
    return true;
  }, []);
  const clear = useCallback(() => {
    releaseVoiceInput(captureRef.current);
    captureRef.current = undefined;
    setStream(undefined);
  }, []);
  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      releaseVoiceInput(captureRef.current);
      captureRef.current = undefined;
    };
  }, []);
  return { clear, replace, stream };
};

type ProposalControls = ReturnType<typeof useProposalState> & {
  readonly stage: (body: string, source: ProposalSource) => void;
};
type OwnedStream = ReturnType<typeof useOwnedStream>;

type StartRealtimeInput = {
  readonly clearStream: OwnedStream["clear"];
  readonly dispatch: Dispatch<VoiceCockpitAction>;
  readonly generation: VoiceSessionGeneration;
  readonly isCurrentGeneration: (generation: VoiceSessionGeneration) => boolean;
  readonly platform: SingleSessionPlatform;
  readonly realtimeStatus: RealtimeStatus;
  readonly replaceStream: OwnedStream["replace"];
  readonly scope?: WorkspaceScope;
  readonly setListening: Dispatch<SetStateAction<boolean>>;
  readonly setOrchestratorContext: Dispatch<
    SetStateAction<undefined | VoiceOrchestratorContext>
  >;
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

const missingVoiceScope = () =>
  withVoiceStartupDiagnostic(
    "node-context",
    Effect.fail(
      new SingleSessionClientError({
        capability: "voice.orchestrator",
        message: "The Maia Node voice orchestrator scope is unavailable.",
        reason: "stale",
      }),
    ),
  );

const issueSetup = (
  input: StartRealtimeInput,
): Effect.Effect<RealtimeSetup | undefined, string> => {
  if (!requiresRealtimeSetup(input)) return Effect.succeed(input.setup);
  const scope = input.scope;
  if (scope === undefined) return missingVoiceScope();
  return Effect.all([
    withVoiceStartupDiagnostic(
      "gateway-token",
      observeVoiceStartup("token", input.platform.realtimeToken.issue()),
    ),
    withVoiceStartupDiagnostic(
      "node-context",
      observeVoiceStartup(
        "node-context",
        input.platform.orchestrator.context(scope),
      ),
    ),
  ]).pipe(
    Effect.map(([setup, orchestratorContext]) => {
      if (!input.isCurrentGeneration(input.generation)) return;
      input.setOrchestratorContext(orchestratorContext);
      return setup;
    }),
  );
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

const realtimeStartProgram = (input: StartRealtimeInput) =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      input.setStarting(true);
    });
    const voiceInput = yield* VoiceInput;
    const capture = yield* withVoiceStartupDiagnostic(
      "microphone",
      observeVoiceStartup("capture", voiceInput.acquire()),
    );
    if (!input.isCurrentGeneration(input.generation)) {
      yield* capture.release;
      return;
    }
    if (!input.replaceStream(capture)) return;
    const setup = yield* issueSetup(input);
    if (setup === undefined || !input.isCurrentGeneration(input.generation))
      return;
    yield* Effect.sync(() => {
      applyRealtimeSetup(input, setup);
      input.setListening(true);
    });
  });

const rejectUnavailableRealtime = (input: StartRealtimeInput) =>
  Effect.sync(() => {
    input.dispatch({
      message: "Realtime voice is available only in Maia Desktop.",
      type: "failed",
    });
  });

const recoverRealtimeStart = (input: StartRealtimeInput, message: string) =>
  Effect.sync(() => {
    input.clearStream();
    if (input.isCurrentGeneration(input.generation))
      input.dispatch({ message, type: "failed" });
  });

const finalizeRealtimeStart = (input: StartRealtimeInput) =>
  Effect.sync(() => {
    if (input.isCurrentGeneration(input.generation)) input.setStarting(false);
  });

const startRealtimeVoice = (
  input: StartRealtimeInput,
): Effect.Effect<void, never, VoiceInput> => {
  if (input.platform.realtimeAvailability !== "desktop-local")
    return rejectUnavailableRealtime(input);
  return realtimeStartProgram(input).pipe(
    Effect.matchEffect({
      onFailure: (error) => recoverRealtimeStart(input, error),
      onSuccess: () => Effect.void,
    }),
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        input.clearStream();
      }),
    ),
    Effect.ensuring(finalizeRealtimeStart(input)),
  );
};

const useRealtimeConnectionState = () => {
  const [feedbackMuted, setFeedbackMuted] = useState(false);
  const [listening, setListening] = useState(false);
  const [orchestratorContext, setOrchestratorContext] =
    useState<VoiceOrchestratorContext>();
  const [realtimeStatus, setRealtimeStatus] =
    useState<RealtimeStatus>("disconnected");
  const [setup, setSetup] = useState<RealtimeSetup>();
  const [starting, setStarting] = useState(false);
  return {
    feedbackMuted,
    listening,
    orchestratorContext,
    realtimeStatus,
    setFeedbackMuted,
    setListening,
    setOrchestratorContext,
    setRealtimeStatus,
    setSetup,
    setStarting,
    setup,
    starting,
  };
};

const useRealtimeState = (scopeKey: string) => {
  const connection = useRealtimeConnectionState();
  const [authorityScopeKey, setAuthorityScopeKey] = useState(scopeKey);
  const [realtimeTranscript, setRealtimeTranscript] = useState<
    readonly RealtimeTranscriptEntry[]
  >([]);
  const [sessionGeneration, setSessionGeneration] = useState(0);
  return {
    ...connection,
    authorityScopeKey,
    realtimeTranscript,
    sessionGeneration,
    setAuthorityScopeKey,
    setRealtimeTranscript,
    setSessionGeneration,
  };
};

type RealtimeState = ReturnType<typeof useRealtimeState>;

type RealtimeScopeResetInput = {
  readonly interruptStart: () => void;
  readonly invalidateCallbacks: () => void;
  readonly ownedStream: OwnedStream;
  readonly scopeKey: string;
  readonly state: RealtimeState;
};

const resetRealtimeScope = (input: RealtimeScopeResetInput): void => {
  input.invalidateCallbacks();
  input.interruptStart();
  input.ownedStream.clear();
  input.state.setListening(false);
  input.state.setOrchestratorContext(undefined);
  input.state.setRealtimeStatus("disconnected");
  input.state.setRealtimeTranscript([]);
  input.state.setSessionGeneration((generation) => generation + 1);
  input.state.setSetup(undefined);
  input.state.setStarting(false);
  input.state.setAuthorityScopeKey(input.scopeKey);
};

const maskStaleRealtimeScope = (state: RealtimeState): RealtimeState => ({
  ...state,
  listening: false,
  orchestratorContext: undefined,
  realtimeStatus: "disconnected",
  realtimeTranscript: [],
  setup: undefined,
  starting: false,
});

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
  const invalidate = useCallback(() => {
    current.current = undefined;
  }, []);
  return { generation, guard, invalidate, isCurrent };
};

type RealtimeVoiceInput = {
  readonly dispatch: Dispatch<VoiceCockpitAction>;
  readonly ownedStream: OwnedStream;
  readonly platform: SingleSessionPlatform;
  readonly scope?: WorkspaceScope;
  readonly scopeKey: string;
};

type StartFiberRef = {
  current?: Fiber.Fiber<void>;
};

const launchRealtimeStart = (
  fiberRef: StartFiberRef,
  program: Effect.Effect<void, never, VoiceInput>,
): void => {
  if (fiberRef.current !== undefined) return;
  const fiber = runVoiceInputEffect(program);
  fiberRef.current = fiber;
  fiber.addObserver(() => {
    if (fiberRef.current === fiber) fiberRef.current = undefined;
  });
};

const useRealtimeScopeReset = (input: RealtimeScopeResetInput): void => {
  const scopeOwner = useRef(input.scopeKey);
  useLayoutEffect(() => {
    if (scopeOwner.current === input.scopeKey) return;
    scopeOwner.current = input.scopeKey;
    resetRealtimeScope(input);
  }, [input]);
};

const useRealtimeStartFiber = () => {
  const startFiber = useRef<Fiber.Fiber<void> | undefined>(undefined);
  const interruptStart = useCallback(() => {
    const fiber = startFiber.current;
    startFiber.current = undefined;
    if (fiber !== undefined) Effect.runFork(Fiber.interrupt(fiber));
  }, []);
  useEffect(() => interruptStart, [interruptStart]);
  return { interruptStart, startFiber };
};

type RealtimeStarterInput = {
  readonly input: RealtimeVoiceInput;
  readonly lifecycle: ReturnType<typeof useVoiceGeneration>;
  readonly startFiber: StartFiberRef;
  readonly state: RealtimeState;
};

const useRealtimeStarter = (options: RealtimeStarterInput) =>
  useCallback(() => {
    launchRealtimeStart(
      options.startFiber,
      startRealtimeVoice({
        ...options.state,
        clearStream: options.input.ownedStream.clear,
        dispatch: options.input.dispatch,
        generation: options.lifecycle.generation,
        isCurrentGeneration: options.lifecycle.isCurrent,
        platform: options.input.platform,
        replaceStream: options.input.ownedStream.replace,
        scope: options.input.scope,
      }),
    );
  }, [options.input, options.lifecycle, options.startFiber, options.state]);

const useRealtimeVoice = (input: RealtimeVoiceInput) => {
  const state = useRealtimeState(input.scopeKey);
  const lifecycle = useVoiceGeneration(input.scopeKey, state.sessionGeneration);
  const { interruptStart, startFiber } = useRealtimeStartFiber();
  useRealtimeScopeReset({
    interruptStart,
    invalidateCallbacks: lifecycle.invalidate,
    ownedStream: input.ownedStream,
    scopeKey: input.scopeKey,
    state,
  });
  const start = useRealtimeStarter({ input, lifecycle, startFiber, state });
  const scopeCurrent = state.authorityScopeKey === input.scopeKey;
  return {
    ...(scopeCurrent ? state : maskStaleRealtimeScope(state)),
    guardRealtimeCallback: lifecycle.guard,
    invalidateRealtimeCallbacks: lifecycle.invalidate,
    start,
  };
};

type RealtimeControls = ReturnType<typeof useRealtimeVoice>;

const clearRealtimeSession = (
  realtime: RealtimeControls,
  ownedStream: OwnedStream,
  status: RealtimeStatus,
): void => {
  realtime.invalidateRealtimeCallbacks();
  realtime.setListening(false);
  realtime.setSetup(undefined);
  realtime.setOrchestratorContext(undefined);
  realtime.setRealtimeStatus(status);
  realtime.setSessionGeneration((generation) => generation + 1);
  ownedStream.clear();
};

const reportRealtimeError = (input: {
  readonly diagnostic?: RealtimePublicDiagnostic;
  readonly ownedStream: OwnedStream;
  readonly proposal: ProposalControls;
  readonly realtime: RealtimeControls;
}): void => {
  Effect.runSync(
    Effect.sync(() => {
      clearRealtimeSession(input.realtime, input.ownedStream, "error");
      const reason = input.diagnostic ?? { code: "provider_error" };
      const parameter =
        reason.parameter === undefined ? "" : `:${reason.parameter}`;
      input.proposal.dispatch({
        message: `Realtime voice disconnected safely. [realtime:${reason.code}${parameter}] ${realtimeRecoveryAction(reason.code)}`,
        type: "failed",
      });
    }),
  );
};

const toggleMicrophone = (
  realtime: RealtimeControls,
  ownedStream: OwnedStream,
): void => {
  if (realtime.starting) return;
  if (realtime.listening)
    clearRealtimeSession(realtime, ownedStream, "disconnected");
  else realtime.start();
};

const useRealtimeStatusHandler = (
  realtime: RealtimeControls,
  ownedStream: OwnedStream,
) => {
  const previous = useRef<RealtimeStatusSnapshot>({
    generation: realtime.sessionGeneration,
    status: "disconnected",
  });
  return useCallback(
    (status: RealtimeStatus) => {
      const transition = advanceRealtimeStatus(
        previous.current,
        realtime.sessionGeneration,
        status,
      );
      previous.current = transition.snapshot;
      if (transition.closesAttempt)
        clearRealtimeSession(realtime, ownedStream, status);
      else realtime.setRealtimeStatus(status);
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

type RelayConfirmationInput = VoiceRelayLifecycleInput & {
  readonly platform: SingleSessionPlatform;
  readonly proposal: ProposalControls;
};

const relayRecoveries = makeVoicePiRelayRecoveryRegistry();

type StageProposalInput = {
  readonly admission: ReturnType<typeof useProposalAdmission>;
  readonly dispatch: Dispatch<VoiceCockpitAction>;
  readonly platform: SingleSessionPlatform;
  readonly scope?: WorkspaceScope;
  readonly scopeGuard: VoiceRelayScopeGuard;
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
          message: publicVoiceRelayError(error),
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
    if (input.scopeGuard.isCurrent(scopeToken))
      input.dispatch({
        commandId: proposal.commandId,
        message: "Workspace authority is unavailable.",
        type: "failed",
      });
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

const useRelayRecovery = (input: RelayConfirmationInput): void => {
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
    const { record } = input.recoveries.get(input.scope);
    if (
      record !== undefined &&
      input.proposal.admission.tryAdmit(record.confirmation.commandId)
    )
      void Effect.runPromise(
        reconcileVoiceRelayRecovery({
          ...input,
          record,
          recoveryScope: input.scope,
          scopeToken,
        }),
      );
  }, [input]);
};

const useRelayActions = (input: RelayConfirmationInput) => {
  const relayAttempt: VoiceRelayAttempt = useRef<string | undefined>(undefined);
  useRelayRecovery(input);
  return {
    cancel: () => {
      dismissPendingVoiceRelay(input, relayAttempt);
    },
    confirm: () => {
      void Effect.runPromise(confirmVoiceRelay(input, relayAttempt));
    },
  };
};

type VoiceActionInput = RelayConfirmationInput & {
  readonly ownedStream: OwnedStream;
  readonly realtime: RealtimeControls;
};

const useVoiceActions = (input: VoiceActionInput) => {
  const relay = useRelayActions(input);
  return {
    cancelPending: relay.cancel,
    confirmPending: relay.confirm,
    reportRealtimeError: (diagnostic?: RealtimePublicDiagnostic) => {
      reportRealtimeError({ ...input, diagnostic });
    },
    reviewDraft: () => {
      input.proposal.stage(input.proposal.state.draft, "text");
    },
    stageToolResult: (result: VoiceOrchestratorCallResult) => {
      stageVoiceOrchestratorResult({
        admission: input.proposal.admission,
        dispatch: input.proposal.dispatch,
        recoveries: input.recoveries,
        result,
        scope: input.scope,
      });
    },
    toggleFeedback: () => {
      input.realtime.setFeedbackMuted((muted: boolean) => !muted);
    },
    toggleMicrophone: () => {
      toggleMicrophone(input.realtime, input.ownedStream);
    },
  };
};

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
  orchestratorContext: input.realtime.orchestratorContext,
  platform: input.platform,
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
): VoiceRelayScopeGuard => {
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

const useScopedProposal = (
  platform: SingleSessionPlatform,
  scope?: WorkspaceScope,
) => {
  const scopeKey = scope?.key ?? "workspace-context-unavailable";
  const state = useProposalState();
  const scopeGuard = useScopeGuard(scopeKey, state.admission, state.dispatch);
  const stage = useStageProposal({
    admission: state.admission,
    dispatch: state.dispatch,
    platform,
    scope,
    scopeGuard,
  });
  return {
    proposal: { ...state, stage } satisfies ProposalControls,
    scopeGuard,
    scopeKey,
  };
};

const useScopedRealtime = (input: {
  readonly ownedStream: OwnedStream;
  readonly platform: SingleSessionPlatform;
  readonly scope?: WorkspaceScope;
  readonly scoped: ReturnType<typeof useScopedProposal>;
}) =>
  useRealtimeVoice({
    dispatch: input.scoped.proposal.dispatch,
    ownedStream: input.ownedStream,
    platform: input.platform,
    scope: input.scope,
    scopeKey: input.scoped.scopeKey,
  });

// The hook composes the independent proposal, relay, and realtime lifecycles.
export const useVoiceSessionController = (
  scope?: WorkspaceScope,
): VoiceSessionController => {
  const platform = useSingleSessionClient();
  const scoped = useScopedProposal(platform, scope);
  const ownedStream = useOwnedStream();
  const realtime = useScopedRealtime({ ownedStream, platform, scope, scoped });
  const actions = useVoiceActions({
    ownedStream,
    platform,
    proposal: scoped.proposal,
    realtime,
    recoveries: relayRecoveries,
    scope,
    scopeGuard: scoped.scopeGuard,
  });
  return projectVoiceController({
    actions,
    handleRealtimeStatus: useRealtimeStatusHandler(realtime, ownedStream),
    ownedStream,
    platform,
    proposal: scoped.proposal,
    realtime,
  });
};
