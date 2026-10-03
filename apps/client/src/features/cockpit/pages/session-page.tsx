import { useCallback, useMemo } from "react";

import type {
  AttentionReason,
  CockpitClient,
  CockpitState,
  SessionState,
} from "@maiaos/client-core/cockpit";
import type { AppRoute } from "@maiaos/client-core/navigation";
import { useLocalSearchParams } from "expo-router";

import { Badge } from "../../../ui/atoms";
import { InlineState } from "../../../ui/molecules";
import { InteractionPanel, useOwnedInteractions } from "../../interaction";
import { DetailTemplate, useDensity } from "../../shell";
import { CockpitPage } from "../frame";
import { gateFor, overviewStatus } from "../lists";
import { keyboardSurface, useCockpitContext, usePageKeys } from "../provider";
import { SessionDetail, type SessionDetailControls } from "../session";

/**
 * The Session's one status, in the lists' words: why it needs a person, or
 * its state. The detail below shows no second one.
 */
function SessionStatus({
  reason,
  state,
}: {
  readonly reason?: AttentionReason;
  readonly state: SessionState;
}) {
  const status = overviewStatus({
    ...(reason === undefined ? {} : { reason }),
    state,
  });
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
  const session = state?.index.sessions.get(sessionId);
  if (session === undefined) return null;
  const attention = state?.attention.find(
    (item) => item.sessionId === sessionId,
  );
  return (
    <SessionStatus
      {...(attention === undefined ? {} : { reason: attention.reason })}
      state={session.state}
    />
  );
}

/** The header's Session action: its recorded questions. */
function HeaderActions({
  sessionId,
  state,
}: {
  readonly sessionId: string;
  readonly state?: CockpitState;
}) {
  const owner = useOwnedInteractions();
  const session = state?.index.sessions.get(sessionId);
  if (session === undefined) return null;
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
  client,
  sessionId,
  state,
}: {
  readonly client?: CockpitClient;
  readonly sessionId: string;
  readonly state?: CockpitState;
}) {
  const { controlsRef, dispatch } = useCockpitContext();
  const wide = useDensity() === "wide";
  const onControls = useCallback(
    (next?: SessionDetailControls) => {
      controlsRef.current = next;
    },
    [controlsRef],
  );
  const session = state?.index.sessions.get(sessionId);
  if (client === undefined || session === undefined)
    return <InlineState text="This Session isn’t on this Node." />;
  const runtime = state?.runtimes.get(sessionId);
  return (
    <DetailTemplate>
      <SessionDetail
        client={client}
        composerSurface={keyboardSurface("composer")}
        key={sessionId}
        onControls={onControls}
        onStop={() => {
          dispatch({ overlay: { kind: "stop", sessionId }, type: "overlay" });
        }}
        projectName={
          state?.index.projects.get(session.projectId)?.name ?? "Session"
        }
        {...(runtime === undefined ? {} : { runtime })}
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
  const { client, state } = context;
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
          {...(client === undefined ? {} : { client })}
          sessionId={sessionId}
          {...(state === undefined ? {} : { state })}
        />
      )}
    </CockpitPage>
  );
}
