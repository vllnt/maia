import { useCallback, useMemo } from "react";

import type {
  CockpitState,
  SessionStatusInput,
} from "@maiaos/client-core/cockpit";
import type { AppRoute } from "@maiaos/client-core/navigation";
import { Result } from "effect";
import { useLocalSearchParams } from "expo-router";

import { Badge, IconButton } from "../../../ui/atoms";
import { InlineState } from "../../../ui/molecules";
import { InteractionPanel, useOwnedInteractions } from "../../interaction";
import { DetailTemplate, useDensity } from "../../shell";
import { CockpitPage } from "../frame";
import { gateFor, overviewStatus, sessionStatusRow } from "../lists";
import {
  keyboardSurface,
  routeRefusal,
  type Routing,
  useCockpitContext,
  usePageKeys,
} from "../provider";
import { SessionDetail, type SessionDetailControls } from "../session";

/**
 * The Session's one status, in the lists' words: why it needs a person, or
 * its state, where a finished turn reads Idle. The detail shows no second.
 */
function SessionStatus({ row }: { readonly row: SessionStatusInput }) {
  const status = overviewStatus(row);
  return <Badge tone={status.tone}>{status.label}</Badge>;
}

/** The Session's status beside its title. */
function TitleStatus({
  sessionId,
  state,
}: {
  readonly sessionId: string;
  readonly state?: CockpitState;
}) {
  const row =
    state === undefined ? undefined : sessionStatusRow(state, sessionId);
  return row === undefined ? null : <SessionStatus row={row} />;
}

const REMOTE_QUESTIONS = "Questions aren’t available for remote Sessions yet.";

/** This computer's Node holds the recorded questions it can show. */
function RemoteQuestions() {
  const { dispatch } = useCockpitContext();
  return (
    <IconButton
      glyph="messageCircleQuestion"
      label="Questions"
      onPress={() => {
        dispatch({ notice: REMOTE_QUESTIONS, type: "notice" });
      }}
      variant="surface"
    />
  );
}

/**
 * The header's Session action: its recorded questions, which the local
 * interaction layer reads, so a remote Session's never reach this Node.
 */
function HeaderActions({
  routing,
  sessionId,
  state,
}: {
  readonly routing?: Routing;
  readonly sessionId: string;
  readonly state?: CockpitState;
}) {
  const owner = useOwnedInteractions();
  const session = state?.index.sessions.get(sessionId);
  if (session === undefined || routing === undefined) return null;
  const holder = routing.ownerOf("session", sessionId);
  if (Result.isFailure(holder)) return null;
  if (holder.success.node.kind !== "local") return <RemoteQuestions />;
  return (
    <InteractionPanel
      key={sessionId}
      {...(owner === undefined ? {} : { owner })}
      target={{ projectId: session.projectId, sessionId }}
    />
  );
}

/** The Session detail in the detail template, or why it cannot show. */
function SessionBody({
  routing,
  sessionId,
  state,
}: {
  readonly routing?: Routing;
  readonly sessionId: string;
  readonly state?: CockpitState;
}) {
  const { controlsRef, dispatch, nodes } = useCockpitContext();
  const wide = useDensity() === "wide";
  const onControls = useCallback(
    (next?: SessionDetailControls) => {
      controlsRef.current = next;
    },
    [controlsRef],
  );
  const session = state?.index.sessions.get(sessionId);
  if (routing === undefined || session === undefined)
    // A remote Node still connecting may hold it.
    return nodes.some((node) => node.health === "connecting") ? (
      <InlineState busy text="Loading…" />
    ) : (
      <InlineState text="This Session isn’t on this Node." />
    );
  const holder = routing.ownerOf("session", sessionId);
  // A Session two Nodes hold would send its turns to a guess: show why instead.
  if (Result.isFailure(holder))
    return <InlineState text={routeRefusal(holder.failure)} />;
  const { attach, client } = holder.success;
  return (
    <DetailTemplate>
      <SessionDetail
        {...(attach === undefined ? {} : { attach })}
        client={client}
        composerSurface={keyboardSurface("composer")}
        key={sessionId}
        onControls={onControls}
        onLifecycle={(action) => {
          dispatch({
            overlay: { action, kind: "lifecycle", sessionId },
            type: "overlay",
          });
        }}
        projectName={
          state?.index.projects.get(session.projectId)?.name ?? "Session"
        }
        revision={session.revision}
        sessionId={sessionId}
        wide={wide}
      />
    </DetailTemplate>
  );
}

/**
 * `/s/[sessionId]`: one Session in the detail template. The detail owns its
 * body and composer; the page owns the header, back and the route.
 */
export function SessionPage() {
  const context = useCockpitContext();
  const { routing, state } = context;
  const { sessionId: raw } = useLocalSearchParams<{ sessionId: string }>();
  const sessionId = typeof raw === "string" ? raw : "";
  const route = useMemo<AppRoute>(
    () => ({ name: "session", sessionId }),
    [sessionId],
  );
  const session = state?.index.sessions.get(sessionId);
  const ids = useMemo(() => [sessionId], [sessionId]);
  usePageKeys({
    ids,
    ...(session === undefined ? {} : { projectId: session.projectId }),
    route,
    sessionId,
  });
  return (
    <CockpitPage
      actions={
        <HeaderActions
          {...(routing === undefined ? {} : { routing })}
          sessionId={sessionId}
          {...(state === undefined ? {} : { state })}
        />
      }
      dock={null}
      route={route}
      title={
        state?.index.projects.get(session?.projectId ?? "")?.name ?? "Session"
      }
      titleAccessory={
        <TitleStatus
          sessionId={sessionId}
          {...(state === undefined ? {} : { state })}
        />
      }
    >
      {gateFor(context) ?? (
        <SessionBody
          {...(routing === undefined ? {} : { routing })}
          sessionId={sessionId}
          {...(state === undefined ? {} : { state })}
        />
      )}
    </CockpitPage>
  );
}
