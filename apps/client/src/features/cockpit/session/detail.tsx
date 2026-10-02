import { type ComponentRef, useEffect, useRef } from "react";

import type {
  CockpitClient,
  SessionRuntime,
} from "@maiaos/client-core/cockpit";
import type { SessionViewState } from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import {
  Badge,
  Button,
  Heading,
  ScrollSurface,
  semanticLabelProps,
} from "../../../ui/atoms";
import { ConfirmAction } from "../overlays";

import { Composer } from "./composer";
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

function DetailHeader({
  onBack,
  projectName,
  runtime,
  sessionId,
  state,
}: {
  readonly onBack: () => void;
  readonly projectName: string;
  readonly runtime?: SessionRuntime;
  readonly sessionId: string;
  readonly state?: SessionViewState;
}) {
  const session = state?.session;
  const heading = useRef<ComponentRef<typeof Heading>>(null);
  // Opening a Session moves focus to its heading.
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <>
      <View
        alignItems="center"
        flexDirection="row"
        flexWrap="wrap"
        gap="$space2"
      >
        <Button onPress={onBack} size="compact" variant="ghost">
          Back
        </Button>
        <Heading
          color="$foreground"
          flex={1}
          fontSize="$body"
          fontWeight="600"
          level={3}
          numberOfLines={1}
          ref={heading}
          tabIndex={-1}
        >
          {projectName}
        </Heading>
        {session === undefined ? undefined : <Badge>{session.state}</Badge>}
      </View>
      <Text color="$mutedForeground" fontSize="$caption" userSelect="text">
        {`${sessionId} · revision ${session?.revision ?? "…"} · ${session?.executor?.kind ?? "no executor"} · ${runtimeLine(runtime)}`}
      </Text>
      {state?.error === undefined ? undefined : (
        <Text color="$errorForeground" fontSize="$caption" role="alert">
          {`The last read failed (${state.error}); showing what the Node last returned.`}
        </Text>
      )}
    </>
  );
}

function Timeline({ state }: { readonly state?: SessionViewState }) {
  return (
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
  );
}

type Props = {
  readonly client: CockpitClient;
  readonly composerSurface: string;
  readonly onBack: () => void;
  readonly onControls: (controls?: SessionDetailControls) => void;
  readonly onStop: () => void;
  readonly projectName: string;
  readonly runtime?: SessionRuntime;
  readonly sessionId: string;
};

/**
 * The focused Session: its Node state, recent turns and a composer. The
 * keyboard and the confirmation dialog reach its actions through
 * `onControls`.
 */
export function SessionDetail({
  client,
  composerSurface,
  onControls,
  onStop,
  sessionId,
  ...header
}: Props) {
  const {
    cancelInterrupt,
    interrupt,
    prepareInterrupt,
    refresh,
    send,
    setDraft,
    state,
    wait,
  } = useSessionView(client, sessionId);
  useEffect(() => {
    onControls({ prepareInterrupt, send, wait });
    return () => {
      onControls();
    };
  }, [onControls, prepareInterrupt, send, wait]);
  const open = state?.turns.some((turn) => OPEN.has(turn.state)) ?? false;
  const known = state === undefined ? {} : { state };
  return (
    <View
      flex={1}
      gap="$space2"
      minHeight={0}
      padding="$space3"
      role="region"
      {...semanticLabelProps(`Session ${sessionId}`)}
    >
      <DetailHeader {...header} sessionId={sessionId} {...known} />
      <Timeline {...known} />
      <Composer
        actions={{
          onDraft: setDraft,
          onInterrupt: prepareInterrupt,
          onRefresh: refresh,
          onSend: send,
          onStop,
          onWait: wait,
        }}
        open={open}
        surfaceId={composerSurface}
        {...known}
      />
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
