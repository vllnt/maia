import { type ComponentRef, type RefObject, useEffect, useRef } from "react";

import type {
  CockpitClient,
  SessionRuntime,
} from "@maiaos/client-core/cockpit";
import type { SessionViewState } from "@maiaos/client-core/session-view";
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

import { Composer, type ComposerActions, SessionActions } from "./composer";
import { TurnEntry } from "./turn-entry";
import { useSessionView } from "./use-view";

export type SessionDetailControls = {
  readonly prepareInterrupt: () => void;
  readonly send: () => void;
  readonly wait: () => void;
};

const OPEN = new Set(["dispatching", "queued", "running"]);

const runtimeLine = (runtime?: SessionRuntime): string =>
  runtime === undefined
    ? "No live runtime"
    : `${runtime.runtime} · ${runtime.health}${runtime.turn === undefined ? "" : " · turn running"}`;

/** Title, Node state and the exact identity, revision and runtime lines. */
function Summary({
  runtime,
  sessionId,
  state,
}: {
  readonly runtime?: SessionRuntime;
  readonly sessionId: string;
  readonly state?: SessionViewState;
}) {
  const session = state?.session;
  return (
    <View gap="$space1">
      <Text color="$mutedForeground" fontSize="$meta" userSelect="text">
        {`${sessionId} · revision ${session?.revision ?? "…"} · ${session?.executor?.kind ?? "no executor"} · ${runtimeLine(runtime)}`}
      </Text>
      <Text color="$mutedForeground" fontSize="$meta">
        {`Updated ${session?.updatedAt.slice(11, 19) ?? "…"} · ${String(state?.turns.length ?? 0)} turns`}
      </Text>
      {state?.error === undefined ? undefined : (
        <Text color="$errorForeground" fontSize="$meta" role="alert">
          {`The last read failed (${state.error}); showing what the Node last returned.`}
        </Text>
      )}
    </View>
  );
}

/** The turns as a conversation on one flat content surface. */
function Conversation({ state }: { readonly state?: SessionViewState }) {
  return (
    <View
      backgroundColor="$card"
      borderColor="$border"
      borderRadius="$panel"
      borderWidth={1}
      flex={1}
      gap="$space2"
      minHeight={0}
      padding="$space4"
    >
      <Heading color="$foreground" fontSize="$body" fontWeight="600" level={4}>
        Conversation
      </Heading>
      <ScrollSurface accessibilityLabel="Turns" flex={1}>
        {state === undefined ? (
          <Text role="status">Loading Session…</Text>
        ) : undefined}
        {state?.turns.length === 0 ? (
          <Text color="$mutedForeground">No turns yet.</Text>
        ) : undefined}
        {state?.turns.map((turn) => (
          <TurnEntry key={turn.turnId} turn={turn} />
        ))}
      </ScrollSurface>
    </View>
  );
}

/** Summary and actions beside the conversation, or above it when narrow. */
function Columns({
  actions,
  open,
  runtime,
  sessionId,
  state,
  wide,
}: {
  readonly actions: ComposerActions;
  readonly open: boolean;
  readonly runtime?: SessionRuntime;
  readonly sessionId: string;
  readonly state?: SessionViewState;
  readonly wide: boolean;
}) {
  const known = state === undefined ? {} : { state };
  return (
    <View
      flex={1}
      flexDirection={wide ? "row" : "column"}
      gap={wide ? "$space6" : "$space4"}
      minHeight={0}
    >
      <View
        gap="$space4"
        maxWidth={wide ? 584 : undefined}
        width={wide ? "40%" : "100%"}
      >
        <Summary
          {...(runtime === undefined ? {} : { runtime })}
          sessionId={sessionId}
          {...known}
        />
        <SessionActions actions={actions} open={open} {...known} />
      </View>
      <Conversation {...known} />
    </View>
  );
}

type Props = {
  readonly client: CockpitClient;
  readonly composerSurface: string;
  /** Omitted where the page header owns back and the title. */
  readonly onBack?: () => void;
  readonly onControls: (controls?: SessionDetailControls) => void;
  readonly onStop: () => void;
  readonly projectName: string;
  readonly runtime?: SessionRuntime;
  readonly sessionId: string;
  /** Wide panels put the summary beside the conversation. */
  readonly wide: boolean;
};

/**
 * The Session view's actions, handed to the keyboard while the detail is
 * open, and its heading, which takes focus when the detail opens.
 */
const useDetailView = (
  client: CockpitClient,
  sessionId: string,
  onControls: Props["onControls"],
) => {
  const view = useSessionView(client, sessionId);
  const { prepareInterrupt, send, wait } = view;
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
  return { heading, view };
};

/**
 * The detail's title and state: under a page header that owns back and the
 * title, a plain heading; otherwise its own header with a back control.
 */
function DetailHeading({
  heading,
  onBack,
  projectName,
  state,
}: {
  readonly heading: RefObject<ComponentRef<typeof Heading> | null>;
  readonly onBack?: () => void;
  readonly projectName: string;
  readonly state?: SessionViewState;
}) {
  const badge =
    state?.session === undefined ? undefined : (
      <Badge tone={stateTone(state.session.state)}>
        {stateLabel(state.session.state)}
      </Badge>
    );
  if (onBack === undefined)
    return (
      <View alignItems="center" flexDirection="row" gap="$space2">
        <Heading
          color="$foreground"
          flex={1}
          fontSize="$control"
          fontWeight="600"
          level={2}
          numberOfLines={1}
        >
          {projectName}
        </Heading>
        {badge}
      </View>
    );
  return (
    <ViewHeader
      headingLevel={3}
      headingRef={heading}
      onBack={onBack}
      title={projectName}
    >
      {badge}
    </ViewHeader>
  );
}

/**
 * The focused Session: its Node state, actions, recent turns and the
 * composer dock. The keyboard and the confirmation dialog reach its actions
 * through `onControls`.
 */
export function SessionDetail({
  client,
  composerSurface,
  onBack,
  onControls,
  onStop,
  projectName,
  runtime,
  sessionId,
  wide,
}: Props) {
  const { heading, view } = useDetailView(client, sessionId, onControls);
  const {
    cancelInterrupt,
    interrupt,
    prepareInterrupt,
    refresh,
    send,
    setDraft,
    state,
    wait,
  } = view;
  const open = state?.turns.some((turn) => OPEN.has(turn.state)) ?? false;
  const known = state === undefined ? {} : { state };
  const actions = {
    onDraft: setDraft,
    onInterrupt: prepareInterrupt,
    onRefresh: refresh,
    onSend: send,
    onStop,
    onWait: wait,
  };
  return (
    <View
      flex={1}
      gap="$space4"
      minHeight={0}
      role="region"
      {...semanticLabelProps(`Session ${sessionId}`)}
    >
      <DetailHeading
        heading={heading}
        {...(onBack === undefined ? {} : { onBack })}
        projectName={projectName}
        {...known}
      />
      <Columns
        actions={actions}
        open={open}
        {...(runtime === undefined ? {} : { runtime })}
        sessionId={sessionId}
        {...known}
        wide={wide}
      />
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
