import { useCallback, useEffect, useRef, useState } from "react";

import { Effect } from "effect";

import { StatusPanel } from "../../ui/molecules/status-panel";
import { useSingleSessionClient } from "../voice/single-session-client-provider";
import { VoiceSessionCockpit } from "../voice/voice-session-cockpit";

import {
  isCurrentWorkspaceScopeLoad,
  projectWorkspaceScopeFailure,
  type WorkspaceScopeBoundaryState,
} from "./workspace-scope-boundary-model";

const useWorkspaceScopeBoundary = () => {
  const service = useSingleSessionClient().workspaceContext;
  const generation = useRef(0);
  const [state, setState] = useState<WorkspaceScopeBoundaryState>(() =>
    service === undefined ? { kind: "unavailable" } : { kind: "loading" },
  );
  const hydrate = useCallback(() => {
    const expectedGeneration = generation.current + 1;
    generation.current = expectedGeneration;
    if (service === undefined) {
      setState({ kind: "unavailable" });
      return;
    }
    setState({ kind: "loading" });
    void Effect.runPromise(service.refresh()).then(
      (scope) => {
        if (isCurrentWorkspaceScopeLoad(generation.current, expectedGeneration))
          setState({ kind: "ready", scope });
      },
      (error: unknown) => {
        if (isCurrentWorkspaceScopeLoad(generation.current, expectedGeneration))
          setState(projectWorkspaceScopeFailure(error));
      },
    );
  }, [service]);

  useEffect(() => {
    const effectGeneration = generation.current + 1;
    generation.current = effectGeneration;
    void Promise.resolve().then(() => {
      if (isCurrentWorkspaceScopeLoad(generation.current, effectGeneration))
        hydrate();
    });
    return () => {
      generation.current += 1;
    };
  }, [hydrate]);

  return { hydrate, state };
};

export function WorkspaceScopeBoundary() {
  const { hydrate, state } = useWorkspaceScopeBoundary();
  if (state.kind === "loading")
    return (
      <StatusPanel
        body="Loading the server-authoritative Workspace context before voice starts."
        kind="loading"
        title="Loading Workspace context…"
      />
    );
  if (state.kind === "error")
    return (
      <StatusPanel
        actionLabel="Try again"
        body="The authoritative Workspace context could not be loaded. Voice remains stopped so it cannot use stale or invented scope."
        kind="error"
        onAction={hydrate}
        title="Couldn’t load Workspace context"
      />
    );
  if (state.kind === "unavailable")
    return <VoiceSessionCockpit key="workspace-context-unavailable" />;
  return <VoiceSessionCockpit key={state.scope.key} scope={state.scope} />;
}
