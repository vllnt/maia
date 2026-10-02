import { useCallback, useMemo } from "react";

import type { AppRoute } from "@maiaos/client-core/navigation";
import { useLocalSearchParams } from "expo-router";

import { InlineState } from "../../../ui/molecules";
import { InteractionPanel, useOwnedInteractions } from "../../interaction";
import { DetailTemplate, useDensity } from "../../shell";
import { CockpitPage } from "../frame";
import { gateFor } from "../lists";
import { keyboardSurface, useCockpitContext, usePageKeys } from "../provider";
import { SessionDetail, type SessionDetailControls } from "../session";

/**
 * `/s/[sessionId]`: one Session in the detail template. The detail owns its
 * body and composer; the page owns the header, back and the route.
 */
export function SessionPage() {
  const context = useCockpitContext();
  const owner = useOwnedInteractions();
  const { client, controlsRef, dispatch, state } = context;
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
  const onControls = useCallback(
    (next?: SessionDetailControls) => {
      controlsRef.current = next;
    },
    [controlsRef],
  );
  const wide = useDensity() === "wide";
  const gate = gateFor(context);
  const projectName =
    state?.index.projects.get(session?.projectId ?? "")?.name ?? "Session";
  const runtime = state?.runtimes.get(sessionId);
  const detail =
    client === undefined || session === undefined ? (
      <InlineState text="This Session isn’t on this Node." />
    ) : (
      <DetailTemplate>
        <SessionDetail
          client={client}
          composerSurface={keyboardSurface("composer")}
          key={sessionId}
          onControls={onControls}
          onStop={() => {
            dispatch({ overlay: { kind: "stop", sessionId }, type: "overlay" });
          }}
          projectName={projectName}
          {...(runtime === undefined ? {} : { runtime })}
          sessionId={sessionId}
          wide={wide}
        />
      </DetailTemplate>
    );
  return (
    <CockpitPage
      actions={
        session === undefined ? undefined : (
          <InteractionPanel
            key={sessionId}
            {...(owner === undefined ? {} : { owner })}
            target={{ projectId: session.projectId, sessionId }}
          />
        )
      }
      dock={null}
      nav={false}
      route={route}
      title="Session"
    >
      {gate ?? detail}
    </CockpitPage>
  );
}
