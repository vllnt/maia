import { type Dispatch, useEffect } from "react";

import { prototypeFixture } from "./workspace-fixture";
import type { WorkspaceAction, WorkspaceState } from "./workspace-model";

export function useWorkspaceFixtureStream(
  state: WorkspaceState,
  dispatch: Dispatch<WorkspaceAction>,
  reducedMotion: boolean,
) {
  const shouldStream = shouldStreamFixture(state);
  useEffect(() => {
    if (!shouldStream) return;
    const timer = setTimeout(
      () => {
        dispatch({ type: "stream-tick" });
      },
      reducedMotion ? 1 : 1200,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [dispatch, reducedMotion, shouldStream, state.streamCursor]);
}

function shouldStreamFixture(state: WorkspaceState) {
  return (
    state.fixtureView === "live" &&
    state.runState === "streaming" &&
    state.streamCursor < prototypeFixture.streamFrames.length
  );
}
