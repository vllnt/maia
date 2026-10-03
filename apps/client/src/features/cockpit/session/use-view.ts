import { useEffect, useMemo, useState } from "react";

import type { CockpitClient } from "@maiaos/client-core/cockpit";
import {
  finalTextTimeline,
  makeSessionView,
  type SessionAttach,
  type SessionView,
  type SessionViewState,
} from "@maiaos/client-core/session-view";
import { Effect, Stream } from "effect";

import { launchEffect } from "../../../platform/runtime";

type Sinks = {
  readonly setState: (state: SessionViewState) => void;
  readonly setView: (view?: SessionView) => void;
};

type Source = {
  readonly attach?: SessionAttach;
  readonly client: CockpitClient;
  readonly sessionId: string;
};

const open = ({ attach, client, sessionId }: Source, sinks: Sinks) =>
  Effect.gen(function* () {
    const view = yield* makeSessionView({
      ...(attach === undefined ? {} : { attach }),
      client,
      sessionId,
      timeline: finalTextTimeline(client),
    });
    yield* Effect.sync(() => {
      sinks.setView(view);
    });
    yield* Effect.forkChild(view.refresh);
    yield* Effect.forkChild(view.follow);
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
    respondApproval: (approvalId: string, decision: "approve" | "deny") => {
      run((current) => current.respondApproval(approvalId, decision))();
    },
    send: run((current) => current.send),
    setDraft: (text: string) => {
      run((current) => current.setDraft(text))();
    },
    wait: run((current) => current.wait()),
  };
};

/**
 * Opens the focused Session's view while it stays focused: its reads, its
 * live item stream and its composer. Another Session gets a new view with
 * an empty draft; nothing carries across. A newer revision in the cockpit
 * (a stop, resume or archive) rereads the view. Its actions keep their
 * identity while the view stays open, so a frame changes no binding.
 */
export function useSessionView(source: Source, revision?: string) {
  const { attach, client, sessionId } = source;
  const [view, setView] = useState<SessionView>();
  const [state, setState] = useState<SessionViewState>();
  useEffect(() => {
    const interrupt = launchEffect(
      open(
        { ...(attach === undefined ? {} : { attach }), client, sessionId },
        {
          setState,
          setView,
        },
      ),
    );
    return () => {
      setView(undefined);
      interrupt();
    };
  }, [attach, client, sessionId]);
  const shown = state?.session?.revision;
  useEffect(() => {
    if (view !== undefined && revision !== undefined && revision !== shown)
      launchEffect(view.refresh);
  }, [revision, shown, view]);
  const actions = useMemo(() => viewActions(view), [view]);
  return { ...actions, state };
}
