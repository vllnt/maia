import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { Text, View } from "@tamagui/core";
import { Effect } from "effect";
import {
  CircleStop,
  Keyboard,
  RotateCcw,
  Terminal,
  TriangleAlert,
  UnlockKeyhole,
} from "lucide-react-native";

import { Button } from "../../ui/atoms/button";
import { Heading } from "../../ui/atoms/heading";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { TextField } from "../../ui/atoms/text-field";
import type { ColorTokens } from "../../ui/tokens";
import type { TerminalClientService } from "../terminal/terminal-client-port";
import { scanLatestTerminal } from "../terminal/terminal-client-port";
import {
  useTerminalClientAvailability,
  useTerminalClientService,
} from "../terminal/terminal-client-provider";
import { projectTerminalOperatorError } from "../terminal/terminal-error-projection";
import { TerminalRenderer } from "../terminal/terminal-renderer";
import { isTerminalTitleAllowed } from "../terminal/terminal-renderer-policy";
import {
  isTerminalOutputRecovery,
  terminalRecoveryDetail,
  type TerminalSessionRecoveryReason,
} from "../terminal/terminal-session-recovery";
import { useTerminalSession } from "../terminal/use-terminal-session";

import type { WorkspaceAction } from "./workspace-model";
import type { TerminalTabBinding, WorkbenchTab } from "./workspace-pane-model";
import {
  cancelTerminalBindingAttempt,
  isTerminalCreateFenced,
  projectTerminalCreateCompletion,
  projectTerminalCreateResult,
  type TerminalBindingAttemptHandle,
  type TerminalBindingMode,
} from "./workspace-terminal-binding";
import { createWorkspaceTerminalStyles as createStyles } from "./workspace-terminal-styles";

type TerminalTab = Extract<WorkbenchTab, { kind: "terminal" }>;
type ProjectedBinding = Extract<TerminalTabBinding, { state: "projected" }>;

const useTerminalTabHandlers = (
  dispatch: React.Dispatch<WorkspaceAction>,
  tabId: string,
) => {
  const handleBound = useCallback(
    (binding: ProjectedBinding) => {
      dispatch({ binding, tabId, type: "bind-terminal-tab" });
    },
    [dispatch, tabId],
  );
  const handleCreateRecoveryRequired = useCallback(
    (workspaceId: string) => {
      dispatch({ type: "fence-terminal-create", workspaceId });
    },
    [dispatch],
  );
  const handleSessionRecovery = useCallback(
    (reason: TerminalSessionRecoveryReason) => {
      dispatch({ reason, tabId, type: "require-terminal-recovery" });
    },
    [dispatch, tabId],
  );
  const handleClearOutputRecovery = useCallback(() => {
    dispatch({ tabId, type: "clear-terminal-output-recovery" });
  }, [dispatch, tabId]);
  return {
    handleBound,
    handleClearOutputRecovery,
    handleCreateRecoveryRequired,
    handleSessionRecovery,
  };
};

export function MobileTerminal({
  colors,
  dispatch,
  suggestedWorkspaceId,
  terminal,
  terminalCreateFences,
}: {
  colors: ColorTokens;
  dispatch: React.Dispatch<WorkspaceAction>;
  suggestedWorkspaceId?: string;
  terminal: TerminalTab;
  terminalCreateFences: readonly string[];
}) {
  const handlers = useTerminalTabHandlers(dispatch, terminal.id);
  return (
    <TerminalShell colors={colors} title={terminal.title}>
      {terminal.binding.state === "unavailable" ? (
        <TerminalBindingPanel
          colors={colors}
          onBound={handlers.handleBound}
          onCreateRecoveryRequired={handlers.handleCreateRecoveryRequired}
          suggestedWorkspaceId={suggestedWorkspaceId}
          terminalCreateFences={terminalCreateFences}
        />
      ) : (
        <ConnectedTerminal
          active
          binding={terminal.binding}
          colors={colors}
          onClearOutputRecovery={handlers.handleClearOutputRecovery}
          onRecoveryRequired={handlers.handleSessionRecovery}
          title={terminal.title}
        />
      )}
    </TerminalShell>
  );
}

export function TerminalWorkspace({
  active,
  colors,
  dispatch,
  suggestedWorkspaceId,
  terminal,
  terminalCreateFences,
}: {
  active: boolean;
  colors: ColorTokens;
  dispatch: React.Dispatch<WorkspaceAction>;
  suggestedWorkspaceId?: string;
  terminal: TerminalTab;
  terminalCreateFences: readonly string[];
}) {
  const handlers = useTerminalTabHandlers(dispatch, terminal.id);
  return (
    <TerminalShell colors={colors} title={terminal.title}>
      {terminal.binding.state === "projected" ? (
        <ConnectedTerminal
          active={active}
          binding={terminal.binding}
          colors={colors}
          onClearOutputRecovery={handlers.handleClearOutputRecovery}
          onRecoveryRequired={handlers.handleSessionRecovery}
          title={terminal.title}
        />
      ) : (
        <TerminalBindingPanel
          colors={colors}
          compact
          onBound={handlers.handleBound}
          onCreateRecoveryRequired={handlers.handleCreateRecoveryRequired}
          suggestedWorkspaceId={suggestedWorkspaceId}
          terminalCreateFences={terminalCreateFences}
        />
      )}
    </TerminalShell>
  );
}

function TerminalShell({
  children,
  colors,
  title,
}: {
  children: React.ReactNode;
  colors: ColorTokens;
  title: string;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View
      {...semanticLabelProps(`${title} terminal workspace`)}
      style={styles.shell}
    >
      {children}
    </View>
  );
}

const bindTerminal = (terminal: {
  readonly generation: number;
  readonly id: string;
  readonly revision: string;
}): ProjectedBinding => ({
  state: "projected",
  terminalGeneration: terminal.generation,
  terminalId: terminal.id,
  terminalRevision: terminal.revision,
});

const loadLatestTerminal = (
  service: TerminalClientService,
  workspaceId: string,
  signal: AbortSignal,
) =>
  Effect.runPromise(scanLatestTerminal(service, { workspaceId }), { signal });

const createTerminal = async (
  service: TerminalClientService,
  workspaceId: string,
  signal: AbortSignal,
) => {
  const result = await Effect.runPromise(
    service.create({
      columns: 80,
      commandId: `desktop_create_${globalThis.crypto.randomUUID().replaceAll("-", "")}`,
      expectedRevision: "0",
      mode: "interactive",
      rows: 24,
      workspaceId,
    }),
    { signal },
  );
  return projectTerminalCreateResult(result);
};

type BindingAttempt = {
  readonly controller: AbortController;
  readonly mode: TerminalBindingMode;
  readonly onBound: (binding: ProjectedBinding) => void;
  readonly onCreateRecoveryRequired: (workspaceId: string) => void;
  readonly service: TerminalClientService;
  readonly setError: (error?: string) => void;
  readonly setRecoveryRequired: (required: boolean) => void;
  readonly workspaceId: string;
};

const runBindingAttempt = async (input: BindingAttempt): Promise<void> => {
  const { controller, mode, service, workspaceId } = input;
  try {
    if (mode === "latest") {
      const terminal = await loadLatestTerminal(
        service,
        workspaceId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (terminal === undefined)
        input.setError("No live terminal exists in that workspace.");
      else input.onBound(bindTerminal(terminal));
      return;
    }
    const projected = await createTerminal(
      service,
      workspaceId,
      controller.signal,
    );
    const completion = projectTerminalCreateCompletion({
      aborted: controller.signal.aborted,
      projection: projected,
    });
    switch (completion.state) {
      case "bind":
        input.onBound(bindTerminal(completion.terminal));

        break;

      case "recovery_required":
        if (!controller.signal.aborted) requireBindingRecovery(input);

        break;

      case "unavailable":
        input.setError(
          "The node did not acknowledge a live terminal creation.",
        );

        break;

      // No default
    }
  } catch (error) {
    handleBindingFailure(input, error);
  }
};

const requireBindingRecovery = (input: BindingAttempt): void => {
  input.onCreateRecoveryRequired(input.workspaceId);
  input.setRecoveryRequired(true);
  input.setError(
    "Terminal creation may have been dispatched. It will not be replayed; inspect `maia terminal list` before starting another terminal.",
  );
};

const handleBindingFailure = (input: BindingAttempt, error: unknown): void => {
  if (input.controller.signal.aborted) return;
  const reason =
    error !== null && typeof error === "object"
      ? Reflect.get(error, "reason")
      : undefined;
  if (reason === "outcome_unknown") {
    requireBindingRecovery(input);
    return;
  }
  input.setError(projectTerminalOperatorError(error, "binding"));
};

const useTerminalBindingState = (suggestedWorkspaceId: string) => {
  const [workspaceId, setWorkspaceId] = useState(suggestedWorkspaceId);
  const [pending, setPending] = useState(false);
  const [recoveryRequired, setRecoveryRequired] = useState(false);
  const [error, setError] = useState<string | undefined>();
  return {
    error,
    pending,
    recoveryRequired,
    setError,
    setPending,
    setRecoveryRequired,
    setWorkspaceId,
    workspaceId,
  };
};

type TerminalBindingState = ReturnType<typeof useTerminalBindingState>;
type TerminalBindingControlState = Pick<
  TerminalBindingState,
  | "recoveryRequired"
  | "setError"
  | "setPending"
  | "setRecoveryRequired"
  | "workspaceId"
>;
type StartBindingInput = {
  readonly attempt: RefObject<TerminalBindingAttemptHandle | undefined>;
  readonly mode: TerminalBindingMode;
  readonly onBound: (binding: ProjectedBinding) => void;
  readonly onCreateRecoveryRequired: (workspaceId: string) => void;
  readonly service: TerminalClientService;
  readonly state: TerminalBindingControlState;
};

const bindingWorkspaceId = (
  mode: TerminalBindingMode,
  state: TerminalBindingControlState,
): string | undefined => {
  const normalized = state.workspaceId.trim();
  if (
    (mode === "latest" || !state.recoveryRequired) &&
    normalized.length > 0 &&
    normalized.length <= 128
  )
    return normalized;
  if (mode === "latest" || !state.recoveryRequired)
    state.setError("Enter a bounded node-owned workspace ID.");
  return;
};

const finishBindingAttempt = (
  input: StartBindingInput,
  controller: AbortController,
): void => {
  if (input.attempt.current?.controller !== controller) return;
  input.attempt.current = undefined;
  if (!controller.signal.aborted) input.state.setPending(false);
};

const startTerminalBinding = (input: StartBindingInput): void => {
  const workspaceId = bindingWorkspaceId(input.mode, input.state);
  if (workspaceId === undefined) return;
  const previous = input.attempt.current;
  if (previous !== undefined) {
    const recoveryRequired = cancelTerminalBindingAttempt(
      previous,
      input.onCreateRecoveryRequired,
    );
    input.attempt.current = undefined;
    if (recoveryRequired && input.mode === "create") {
      input.state.setRecoveryRequired(true);
      input.state.setPending(false);
      input.state.setError(
        "The prior create may have been dispatched. Attach the existing terminal; a replacement create is fenced.",
      );
      return;
    }
  }
  input.state.setPending(true);
  input.state.setError(undefined);
  const controller = new AbortController();
  input.attempt.current = { controller, mode: input.mode, workspaceId };
  void runBindingAttempt({
    controller,
    mode: input.mode,
    onBound: input.onBound,
    onCreateRecoveryRequired: input.onCreateRecoveryRequired,
    service: input.service,
    setError: input.state.setError,
    setRecoveryRequired: input.state.setRecoveryRequired,
    workspaceId,
  }).finally(() => {
    finishBindingAttempt(input, controller);
  });
};

type UseTerminalBindingInput = {
  readonly onBound: (binding: ProjectedBinding) => void;
  readonly onCreateRecoveryRequired: (workspaceId: string) => void;
  readonly suggestedWorkspaceId: string;
  readonly terminalCreateFences: readonly string[];
};

const useTerminalAttemptCleanup = (
  attempt: RefObject<TerminalBindingAttemptHandle | undefined>,
  onCreateRecoveryRequired: (workspaceId: string) => void,
): void => {
  useEffect(
    () => () => {
      const current = attempt.current;
      attempt.current = undefined;
      if (current !== undefined)
        cancelTerminalBindingAttempt(current, onCreateRecoveryRequired);
    },
    [attempt, onCreateRecoveryRequired],
  );
};

function useTerminalBinding(input: UseTerminalBindingInput) {
  const {
    onBound,
    onCreateRecoveryRequired,
    suggestedWorkspaceId,
    terminalCreateFences,
  } = input;
  const service = useTerminalClientService();
  const attempt = useRef<TerminalBindingAttemptHandle | undefined>(undefined);
  const state = useTerminalBindingState(suggestedWorkspaceId);
  const {
    recoveryRequired,
    setError,
    setPending,
    setRecoveryRequired,
    workspaceId,
  } = state;
  useTerminalAttemptCleanup(attempt, onCreateRecoveryRequired);
  const connect = useCallback(
    (mode: TerminalBindingMode) => {
      if (
        mode === "create" &&
        isTerminalCreateFenced(terminalCreateFences, workspaceId)
      ) {
        setRecoveryRequired(true);
        setError(
          "Terminal creation is fenced for this workspace after an unknown or cancelled dispatch. Attach the existing terminal instead.",
        );
        return;
      }
      startTerminalBinding({
        attempt,
        mode,
        onBound,
        onCreateRecoveryRequired,
        service,
        state: {
          recoveryRequired,
          setError,
          setPending,
          setRecoveryRequired,
          workspaceId,
        },
      });
    },
    [
      onBound,
      onCreateRecoveryRequired,
      recoveryRequired,
      service,
      setError,
      setPending,
      setRecoveryRequired,
      terminalCreateFences,
      workspaceId,
    ],
  );
  return {
    ...state,
    connect,
    createFenced: isTerminalCreateFenced(terminalCreateFences, workspaceId),
    recoveryRequired:
      recoveryRequired ||
      isTerminalCreateFenced(terminalCreateFences, workspaceId),
  };
}

function TerminalBindingActions({
  attachDisabled,
  compact,
  connect,
  createDisabled,
}: {
  attachDisabled: boolean;
  compact: boolean;
  connect: (mode: TerminalBindingMode) => void;
  createDisabled: boolean;
}) {
  const handleAttachLatest = useCallback(() => {
    connect("latest");
  }, [connect]);
  const handleCreate = useCallback(() => {
    connect("create");
  }, [connect]);
  return (
    <>
      <Button
        disabled={attachDisabled}
        onPress={handleAttachLatest}
        size={compact ? "compact" : "default"}
        variant="secondary"
      >
        Attach latest
      </Button>
      <Button
        disabled={createDisabled}
        onPress={handleCreate}
        size={compact ? "compact" : "default"}
        variant="primary"
      >
        Create terminal
      </Button>
    </>
  );
}

function TerminalBindingAdvanced({
  binding,
  colors,
  unavailable,
}: {
  binding: ReturnType<typeof useTerminalBinding>;
  colors: ColorTokens;
  unavailable: boolean;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const handleWorkspaceIdChange = binding.setWorkspaceId;
  return (
    <View style={styles.advancedBinding}>
      <TextField
        accessibilityLabel="Maia workspace ID"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!unavailable && !binding.pending}
        maxLength={128}
        onChangeText={handleWorkspaceIdChange}
        placeholder="Node-owned workspace ID"
        style={styles.workspaceInput}
        value={binding.workspaceId}
      />
      <Text style={styles.contractText}>
        Credentials and the private connection descriptor never enter the
        renderer.
      </Text>
    </View>
  );
}

function TerminalBindingSummary({ colors }: { colors: ColorTokens }) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <>
      <View style={styles.bindingIdentity}>
        <Terminal color={colors.terminalMuted} size={14} />
        <Text style={styles.bindingTitle}>Terminal not attached</Text>
      </View>
      <Text style={styles.bindingDetail}>
        Attach the latest terminal or create one on the running Maia node.
      </Text>
    </>
  );
}

function TerminalBindingControls({
  actionStyle,
  binding,
  compact,
  connect,
  onToggleAdvanced,
  unavailable,
}: {
  actionStyle: ReturnType<typeof createStyles>["actions"];
  binding: ReturnType<typeof useTerminalBinding>;
  compact: boolean;
  connect: (mode: TerminalBindingMode) => void;
  onToggleAdvanced: () => void;
  unavailable: boolean;
}) {
  return (
    <View
      {...semanticLabelProps("Terminal attach controls")}
      style={actionStyle}
    >
      <TerminalBindingActions
        attachDisabled={unavailable || binding.pending}
        compact={compact}
        connect={connect}
        createDisabled={
          unavailable ||
          binding.pending ||
          binding.recoveryRequired ||
          binding.createFenced
        }
      />
      <Button
        onPress={onToggleAdvanced}
        size={compact ? "compact" : "default"}
        variant="ghost"
      >
        Advanced
      </Button>
    </View>
  );
}

function TerminalBindingPanel({
  colors,
  compact = false,
  onBound,
  onCreateRecoveryRequired,
  suggestedWorkspaceId = "",
  terminalCreateFences,
}: {
  colors: ColorTokens;
  compact?: boolean;
  onBound: (binding: ProjectedBinding) => void;
  onCreateRecoveryRequired: (workspaceId: string) => void;
  suggestedWorkspaceId?: string;
  terminalCreateFences: readonly string[];
}) {
  const availability = useTerminalClientAvailability();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const binding = useTerminalBinding({
    onBound,
    onCreateRecoveryRequired,
    suggestedWorkspaceId,
    terminalCreateFences,
  });
  const styles = useMemo(() => createStyles(colors), [colors]);
  const unavailable = availability === "unavailable";
  const bindingError = terminalBindingError(unavailable, binding);
  const connect = useCallback(
    (mode: TerminalBindingMode) => {
      if (binding.workspaceId.trim().length === 0) setAdvancedOpen(true);
      binding.connect(mode);
    },
    [binding],
  );
  return (
    <View style={styles.bindingBody}>
      <TerminalBindingSummary colors={colors} />
      <TerminalBindingControls
        actionStyle={styles.actions}
        binding={binding}
        compact={compact}
        connect={connect}
        onToggleAdvanced={() => {
          setAdvancedOpen((open) => !open);
        }}
        unavailable={unavailable}
      />
      {advancedOpen ? (
        <TerminalBindingAdvanced
          binding={binding}
          colors={colors}
          unavailable={unavailable}
        />
      ) : null}
      {bindingError === undefined ? null : (
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {bindingError}
        </Text>
      )}
    </View>
  );
}

const terminalBindingError = (
  unavailable: boolean,
  binding: ReturnType<typeof useTerminalBinding>,
): string | undefined =>
  (unavailable
    ? "Live terminal transport is unavailable in this browser preview."
    : binding.error) ??
  (binding.createFenced
    ? "Terminal creation is recovery-fenced for this workspace. Attach the possibly-created terminal; replacement creates stay disabled."
    : undefined);

const useTerminalRendererCallbacks = (
  session: ReturnType<typeof useTerminalSession>,
  setDisplayTitle: React.Dispatch<React.SetStateAction<string>>,
) => {
  const write = session.write;
  const handleData = useCallback(
    (data: string) => {
      void write(data);
    },
    [write],
  );
  const handleTitleChange = useCallback(
    (nextTitle: string) => {
      if (isTerminalTitleAllowed(nextTitle)) setDisplayTitle(nextTitle);
    },
    [setDisplayTitle],
  );
  return { handleData, handleTitleChange };
};

function ConnectedTerminal({
  active,
  binding,
  colors,
  onClearOutputRecovery,
  onRecoveryRequired,
  title,
}: {
  active: boolean;
  binding: ProjectedBinding;
  colors: ColorTokens;
  onClearOutputRecovery: () => void;
  onRecoveryRequired: (reason: TerminalSessionRecoveryReason) => void;
  title: string;
}) {
  const session = useTerminalSession({
    enabled: active,
    onRecoveryRequired,
    recovery: binding.recovery,
    terminalId: binding.terminalId,
  });
  const [displayTitle, setDisplayTitle] = useState(title);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { handleData, handleTitleChange } = useTerminalRendererCallbacks(
    session,
    setDisplayTitle,
  );
  const handleResize = session.resize;

  if (!active) {
    return <DetachedTerminal colors={colors} />;
  }

  if (binding.recovery !== undefined) {
    return (
      <TerminalRecoveryPanel
        colors={colors}
        onClearOutputRecovery={onClearOutputRecovery}
        reason={binding.recovery}
        title={displayTitle}
      />
    );
  }

  return (
    <View style={styles.viewport}>
      <TerminalRenderer
        colors={colors}
        inputEnabled={session.inputEnabled}
        onData={handleData}
        onResize={handleResize}
        onTitleChange={handleTitleChange}
        output={session.output}
        title={displayTitle}
      />
      <View
        {...semanticLabelProps(`Terminal status ${session.status}`)}
        style={styles.terminalControls}
      >
        <Text style={styles.status}>{session.status}</Text>
        <TerminalHeaderActions session={session} />
      </View>
      <Text accessibilityLiveRegion="polite" style={styles.liveDetail}>
        {session.detail}
      </Text>
    </View>
  );
}

function TerminalRecoveryPanel({
  colors,
  onClearOutputRecovery,
  reason,
  title,
}: {
  colors: ColorTokens;
  onClearOutputRecovery: () => void;
  reason: TerminalSessionRecoveryReason;
  title: string;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.bindingBody}>
      <TriangleAlert color={colors.statusWarningForeground} size={22} />
      <Heading level={2} style={styles.bindingTitle}>
        {title} requires recovery
      </Heading>
      <Text accessibilityLiveRegion="assertive" style={styles.errorText}>
        {terminalRecoveryDetail(reason)}
      </Text>
      {isTerminalOutputRecovery(reason) ? (
        <Button onPress={onClearOutputRecovery} variant="primary">
          Reload durable output
        </Button>
      ) : null}
    </View>
  );
}

type ConnectedSession = ReturnType<typeof useTerminalSession>;

function DetachedTerminal({ colors }: { colors: ColorTokens }) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.detachedBody}>
      <Terminal color={colors.terminalMuted} size={22} />
      <Heading level={2} style={styles.bindingTitle}>
        Terminal detached
      </Heading>
      <Text style={styles.bindingDetail}>
        Select this pane to remount its renderer. The node-owned terminal was
        not closed.
      </Text>
    </View>
  );
}

function TerminalHeaderActions({ session }: { session: ConnectedSession }) {
  const close = session.close;
  const interrupt = session.interrupt;
  const release = session.release;
  const retryConnection = session.retryConnection;
  const takeControl = session.takeControl;
  const handleClose = useCallback(() => {
    void close();
  }, [close]);
  const handleInterrupt = useCallback(() => {
    void interrupt();
  }, [interrupt]);
  const handleTakeControl = useCallback(() => {
    void takeControl();
  }, [takeControl]);
  const handleRelease = useCallback(() => {
    void release();
  }, [release]);
  const handleReconnect = useCallback(() => {
    retryConnection();
  }, [retryConnection]);
  if (session.status === "observing" || session.status === "denied") {
    return (
      <Button icon={Keyboard} onPress={handleTakeControl} variant="primary">
        {session.status === "denied" ? "Request again" : "Take control"}
      </Button>
    );
  }
  if (
    session.status === "error" ||
    session.status === "offline" ||
    session.status === "stale"
  ) {
    return (
      <Button icon={RotateCcw} onPress={handleReconnect} variant="secondary">
        Reconnect
      </Button>
    );
  }
  if (session.status === "controlPending") {
    return <Text style={{ opacity: 0.8 }}>Waiting for control…</Text>;
  }
  if (session.status !== "controlled") return null;
  return (
    <>
      <Button icon={Keyboard} onPress={handleInterrupt} variant="secondary">
        Interrupt
      </Button>
      <Button icon={UnlockKeyhole} onPress={handleRelease} variant="secondary">
        Release
      </Button>
      <Button icon={CircleStop} onPress={handleClose} variant="danger">
        Close
      </Button>
    </>
  );
}
