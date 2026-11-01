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
import { ShellDock } from "../../shell";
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

/** Title, Project, agent, model, account, turns, time and tokens. */
function Summary({
  level,
  projectName,
  state,
  summary,
}: {
  /** 2 under a page title, 3 under the detail's own heading. */
  readonly level: 2 | 3;
  readonly projectName: string;
  readonly state?: SessionViewState;
  readonly summary: SessionSummary;
}) {
  return (
    <View gap="$space1" role="group" {...semanticLabelProps("Summary")}>
      <Heading
        color="$foreground"
        fontSize="$body"
        fontWeight="600"
        level={level}
      >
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
          `${String(summary.turns)} ${summary.turns === 1 ? "turn" : "turns"}`,
          summary.elapsed,
          summary.tokens === undefined ? undefined : `${summary.tokens} tokens`,
        ])}
      </Text>
      {state?.error === undefined ? undefined : (
        <Text color="$errorForeground" fontSize="$meta" role="alert">
          Couldn’t refresh. Showing the last known state.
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
   * Back to the list, with the Project title and state. A page whose shell
   * header owns back, the title and the state badge omits it.
   */
  readonly onBack?: () => void;
  readonly onControls: (controls?: SessionDetailControls) => void;
  readonly onLifecycle: (action: LifecycleAction) => void;
  readonly projectName: string;
  /** The Session revision the cockpit holds; a newer one rereads the view. */
  readonly revision?: string;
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

/** What the conversation shows of the view: loading, live and pruned. */
const conversationState = (state?: SessionViewState) => ({
  ...(state?.live === undefined ? {} : { live: state.live }),
  loading: state === undefined,
  pruned: state?.prunedBefore !== undefined,
});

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
  const { composerSurface, onBack, projectName, sessionId, wide } = props;
  const {
    actions,
    cancelInterrupt,
    heading,
    interrupt,
    respondApproval,
    state,
  } = useDetailView(props);
  const { available, conversation, summary } = useProjections(state);
  const busy = state?.busy !== undefined;
  const conversationActions = useMemo(
    () => ({ busy, onApproval: respondApproval }),
    [busy, respondApproval],
  );
  const known = state === undefined ? {} : { state };
  // Under a page title the detail's own headings rank second.
  const level = onBack === undefined ? 2 : 3;
  return (
    <View
      flex={1}
      gap="$space4"
      minHeight={0}
      role="region"
      {...semanticLabelProps(`Session ${sessionId}`)}
    >
      {onBack === undefined ? undefined : (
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
            actions={conversationActions}
            agent={summary.executor ?? "Session"}
            {...conversationState(state)}
            scroll={wide}
            turns={conversation}
          />
        }
        wide={wide}
      >
        <Summary
          level={level}
          projectName={projectName}
          {...known}
          summary={summary}
        />
        <SessionActions actions={actions} available={available} {...known} />
        <ChangesPanel level={level} {...known} />
      </Body>
      {/* In the shell's dock under a page frame, else in place. */}
      <ShellDock>
        <Composer actions={actions} surfaceId={composerSurface} {...known} />
      </ShellDock>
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
      action="Interrupt"
      detail={
        retry
          ? "Not sure the last interrupt went through. Interrupt again to retry safely."
          : "The agent stops working on the current message."
      }
      onCancel={onCancel}
      onConfirm={onConfirm}
      title="Interrupt the reply?"
    />
  );
}
