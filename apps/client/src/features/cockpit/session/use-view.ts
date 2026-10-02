import { useEffect, useState } from "react";

import type { CockpitClient } from "@maiaos/client-core/cockpit";
import {
  finalTextTimeline,
  makeSessionView,
  type SessionView,
  type SessionViewState,
} from "@maiaos/client-core/session-view";
import { Effect, Stream } from "effect";

import { launchEffect } from "../../../platform/runtime";

type Sinks = {
  readonly setState: (state: SessionViewState) => void;
  readonly setView: (view?: SessionView) => void;
};

const open = (client: CockpitClient, sessionId: string, sinks: Sinks) =>
  Effect.gen(function* () {
    const view = yield* makeSessionView({
      client,
      sessionId,
      timeline: finalTextTimeline(client),
    });
    yield* Effect.sync(() => {
      sinks.setView(view);
    });
    yield* Effect.forkChild(view.refresh);
    yield* Stream.runForEach(view.changes, (next) =>
      Effect.sync(() => {
        sinks.setState(next);
      }),
    );
  });

const viewActions = (view?: SessionView) => {
  const run = (pick: (current: SessionView) => Effect.Effect<void>) => () => {
    if (view !== undefined) launchEffect(pick(view));
  };
  return {
    cancelInterrupt: run((current) => current.cancelInterrupt),
    interrupt: run((current) => current.interrupt),
    prepareInterrupt: run((current) => current.prepareInterrupt),
    refresh: run((current) => current.refresh),
    send: run((current) => current.send),
    setDraft: (text: string) => {
      run((current) => current.setDraft(text))();
    },
    wait: run((current) => current.wait()),
  };
};

/**
 * Opens the focused Session's view while it stays focused. Another Session
 * gets a new view with an empty draft; nothing carries across.
 */
export function useSessionView(client: CockpitClient, sessionId: string) {
  const [view, setView] = useState<SessionView>();
  const [state, setState] = useState<SessionViewState>();
  useEffect(() => {
    const interrupt = launchEffect(
      open(client, sessionId, { setState, setView }),
    );
    return () => {
      setView(undefined);
      interrupt();
    };
  }, [client, sessionId]);
  return { ...viewActions(view), state };
}
