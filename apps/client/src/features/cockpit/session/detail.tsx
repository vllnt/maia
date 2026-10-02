import {
  type ComponentRef,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
} from "react";

import type {
  CockpitClient,
  LifecycleAction,
  SessionRuntime,
} from "@maiaos/client-core/cockpit";
import {
  projectConversation,
  projectSessionSummary,
  sessionActions,
  type SessionAttach,
  type SessionSummary,
  type SessionViewState,
} from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import {
  Badge,
  Heading,
  ScrollSurface,
  semanticLabelProps,
} from "../../../ui/atoms";
import { ViewHeader } from "../../../ui/molecules";
import { stateLabel, stateTone } from "../lists";
import { ConfirmAction } from "../overlays";

import { ChangesPanel } from "./changes";
import { Composer, type ComposerActions, SessionActions } from "./composer";
import { Conversation } from "./conversation";
import { useSessionView } from "./use-view";

export type SessionDetailControls = {
  readonly prepareInterrupt: () => void;
  readonly send: () => void;
  readonly wait: () => void;
};

const runtimeLine = (runtime?: SessionRuntime): string =>
  runtime === undefined
    ? "no live runtime"
    : `${runtime.runtime} ${runtime.health}`;

const join = (parts: readonly (string | undefined)[]) =>
  parts.filter((part) => part !== undefined && part !== "").join(" · ");

/** The Node-reported Session state. */
function StateBadge({ state }: { readonly state?: SessionViewState }) {
  const session = state?.session;
  if (session === undefined) return null;
  return (
    <Badge tone={stateTone(session.state)}>{stateLabel(session.state)}</Badge>
  );
}

/** Title, Project, executor, model, account, time, tokens and identity. */
function Summary({
  projectName,
  runtime,
  sessionId,
  state,
  summary,
}: {
  readonly projectName: string;
  readonly runtime?: SessionRuntime;
  readonly sessionId: string;
  readonly state?: SessionViewState;
  readonly summary: SessionSummary;
}) {
  return (
    <View gap="$space1" role="group" {...semanticLabelProps("Summary")}>
      <Heading color="$foreground" fontSize="$body" fontWeight="600" level={3}>
        {summary.title}
      </Heading>
      <Text color="$mutedForeground" fontSize="$control">
        {join([
          projectName,
          summary.executor,
          summary.model,
          summary.connection,
        ])}
      </Text>
      <Text color="$mutedForeground" fontSize="$meta">
        {join([
          summary.elapsed === undefined
            ? undefined
            : `${summary.elapsed} elapsed`,
          summary.tokens === undefined ? undefined : `${summary.tokens} tokens`,
          `${String(summary.turns)} ${summary.turns === 1 ? "turn" : "turns"}`,
          runtimeLine(runtime),
        ])}
      </Text>
      <Text color="$mutedForeground" fontSize="$meta" userSelect="text">
        {`${sessionId} · revision ${state?.session?.revision ?? "…"}`}
      </Text>
      {state?.error === undefined ? undefined : (
        <Text color="$errorForeground" fontSize="$meta" role="alert">
          {`Read failed (${state.error})`}
        </Text>
      )}
    </View>
  );
}

type Props = {
  readonly attach?: SessionAttach;
  readonly client: CockpitClient;
  readonly composerSurface: string;
  /**
   * Back to the list, with the Project title. A page whose shell header
   * owns back and the title omits it; the state badge stays either way.
   */
  readonly onBack?: () => void;
  readonly onControls: (controls?: SessionDetailControls) => void;
  readonly onLifecycle: (action: LifecycleAction) => void;
  readonly projectName: string;
  /** The Session revision the cockpit holds; a newer one rereads the view. */
  readonly revision?: string;
  readonly runtime?: SessionRuntime;
  readonly sessionId: string;
  /** Wide panels put the summary beside the conversation. */
  readonly wide: boolean;
};

/**
 * The Session view's actions, handed to the keyboard while the detail is
 * open, and its heading, which takes focus when the detail opens.
 */
const useDetailView = (props: Props) => {
  const { attach, client, onControls, onLifecycle, revision, sessionId } =
    props;
  const view = useSessionView(
    { ...(attach === undefined ? {} : { attach }), client, sessionId },
    revision,
  );
  const { prepareInterrupt, refresh, send, setDraft, wait } = view;
  useEffect(() => {
    onControls({ prepareInterrupt, send, wait });
    return () => {
      onControls();
    };
  }, [onControls, prepareInterrupt, send, wait]);
  const heading = useRef<ComponentRef<typeof Heading>>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const actions: ComposerActions = {
    onDraft: setDraft,
    onInterrupt: prepareInterrupt,
    onLifecycle,
    onRefresh: refresh,
    onSend: send,
    onWait: wait,
  };
  return { ...view, actions, heading };
};

/** The view's projections: conversation, summary and available actions. */
const useProjections = (state?: SessionViewState) =>
  useMemo(() => {
    const conversation = projectConversation(state?.turns ?? [], state?.live);
    return {
      available: sessionActions(state?.session, state?.turns ?? []),
      conversation,
      summary: projectSessionSummary({
        ...(state?.connectionName === undefined
          ? {}
          : { connectionName: state.connectionName }),
        conversation,
        ...(state?.live === undefined ? {} : { live: state.live }),
        ...(state?.observedAt === undefined ? {} : { now: state.observedAt }),
        ...(state?.session === undefined ? {} : { session: state.session }),
      }),
    };
  }, [state]);

/**
 * Wide panels scroll the summary column and the conversation apart;
 * narrow ones stack them in one scroll.
 */
function Body({
  children,
  conversation,
  wide,
}: {
  readonly children: ReactNode;
  readonly conversation: ReactNode;
  readonly wide: boolean;
}) {
  if (!wide)
    return (
      <ScrollSurface accessibilityLabel="Session" flex={1}>
        <View gap="$space4">
          {children}
          {conversation}
        </View>
      </ScrollSurface>
    );
  return (
    <View flex={1} flexDirection="row" gap="$space6" minHeight={0}>
      <ScrollSurface
        accessibilityLabel="Session summary"
        flexGrow={0}
        maxWidth={584}
        width="40%"
      >
        <View gap="$space4">{children}</View>
      </ScrollSurface>
      {conversation}
    </View>
  );
}

/**
 * The focused Session: its summary, actions and changed files beside the
 * live conversation, and the composer dock below. The keyboard and the
 * confirmation dialogs reach its actions through `onControls`.
 */
export function SessionDetail(props: Props) {
  const { composerSurface, onBack, projectName, runtime, sessionId, wide } =
    props;
  const { actions, cancelInterrupt, heading, interrupt, state } =
    useDetailView(props);
  const { available, conversation, summary } = useProjections(state);
  const known = state === undefined ? {} : { state };
  return (
    <View
      flex={1}
      gap="$space4"
      minHeight={0}
      role="region"
      {...semanticLabelProps(`Session ${sessionId}`)}
    >
      {onBack === undefined ? (
        <StateBadge {...known} />
      ) : (
        <ViewHeader
          headingLevel={2}
          headingRef={heading}
          onBack={onBack}
          title={projectName}
        >
          <StateBadge {...known} />
        </ViewHeader>
      )}
      <Body
        conversation={
          <Conversation
            agent={summary.executor ?? "Session"}
            {...(state?.live === undefined ? {} : { live: state.live })}
            loading={state === undefined}
            scroll={wide}
            turns={conversation}
          />
        }
        wide={wide}
      >
        <Summary
          projectName={projectName}
          {...(runtime === undefined ? {} : { runtime })}
          sessionId={sessionId}
          {...known}
          summary={summary}
        />
        <SessionActions actions={actions} available={available} {...known} />
        <ChangesPanel {...known} />
      </Body>
      <Composer actions={actions} surfaceId={composerSurface} {...known} />
      <InterruptConfirm
        onCancel={cancelInterrupt}
        onConfirm={interrupt}
        {...known}
      />
    </View>
  );
}

/** Shows the exact turn, revision and command an interrupt will use. */
function InterruptConfirm({
  onCancel,
  onConfirm,
  state,
}: {
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly state?: SessionViewState;
}) {
  const request = state?.pendingInterrupt;
  if (request === undefined) return null;
  const retry =
    state?.notice?.kind === "failed" &&
    state.notice.action === "interrupt" &&
    state.notice.reason === "outcome_unknown";
  return (
    <ConfirmAction
      action={retry ? "Retry interrupt" : "Interrupt turn"}
      detail={`Interrupt ${request.turnId} at revision ${request.expectedRevision} (command ${request.commandId}). The turn settles as interrupted.${retry ? " The last attempt has an unknown outcome; this repeats the same command." : ""}`}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
