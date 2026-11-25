"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Effect, Exit } from "effect";

import { listHarnesses } from "../composer";
import { useHost, useResource } from "../host";
import type { ProjectSummary } from "../projects";

import { startSession } from "./commands";
import {
  keptAttempt,
  type NewSessionDraft,
  type NewSessionForm,
  newSessionForm,
  type NextRun,
  nextRun,
  runningStep,
  type RunState,
  sessionMayExist,
  type StartedSession,
  stoppedRun,
} from "./form";

/** What the dialog renders and the calls its handlers make. */
export type NewSession = {
  readonly draft: NewSessionDraft;
  readonly form: NewSessionForm;
  readonly handleChange: (change: Partial<NewSessionDraft>) => void;
  readonly handleSend: () => void;
  /** True while a run is in flight, and after one that may have made a Session: the fields then keep what the run sent. */
  readonly held: boolean;
  readonly state: RunState;
};

const IDLE: RunState = { status: "idle" };

/** The draft and whether the person pressed Start Session, so a missing field shows its problem. */
const useDraft = (projectId: string) => {
  const [draft, setDraft] = useState<NewSessionDraft>({
    harnessId: "",
    message: "",
    projectId,
    title: "",
  });
  const [attempted, setAttempted] = useState(false);
  const handleChange = useCallback((next: Partial<NewSessionDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
  }, []);
  const markAttempted = useCallback(() => {
    setAttempted(true);
  }, []);
  return { attempted, draft, handleChange, markAttempted };
};

/** The reading of the draft; `harness.installed.list` supplies the harnesses, and a refusal or no answer leaves the selector out. */
const useForm = (
  draft: NewSessionDraft,
  projects: readonly ProjectSummary[],
  attempted: boolean,
) => {
  const harnesses = useResource(listHarnesses, "offline");
  return useMemo(
    () =>
      newSessionForm(
        draft,
        {
          ...(harnesses.status === "ready"
            ? { harnesses: harnesses.value }
            : {}),
          projects,
        },
        attempted,
      ),
    [attempted, draft, harnesses, projects],
  );
};

/** `startSession`, then its end folded into the dialog: the started Session goes to `onStarted`, a failure into the state. */
const runProgram = (
  next: NextRun,
  setState: (state: RunState) => void,
  onStarted: (session: StartedSession) => void,
) =>
  startSession(next, (outcome) => {
    setState({ status: "running", step: runningStep(outcome) });
  }).pipe(
    Effect.flatMap((end) =>
      Effect.sync(() => {
        if (end.status === "started") onStarted(end.session);
        else setState(end);
      }),
    ),
  );

/**
 * One run at a time of `startSession` in the page's runtime. The state
 * follows the step the SDK reports, then how the run ended. Closing the
 * dialog interrupts a run still in flight, which aborts its request.
 */
const useRun = (onStarted: (session: StartedSession) => void) => {
  const { runtime } = useHost();
  const [state, setState] = useState<RunState>(IDLE);
  const stop = useRef<() => void>(undefined);
  useEffect(
    () => () => {
      stop.current?.();
    },
    [],
  );
  const run = useCallback(
    (next: NextRun) => {
      setState({ status: "running", step: runningStep(next.resume?.outcome) });
      stop.current = runtime.runCallback(
        runProgram(next, setState, onStarted),
        {
          onExit: (exit) => {
            if (Exit.isFailure(exit) && !Exit.hasInterrupts(exit))
              setState({ failure: stoppedRun(), status: "failed" });
          },
        },
      );
    },
    [onStarted, runtime],
  );
  return { run, state };
};

/**
 * The New Session dialog's state: the draft, its reading by `newSessionForm`
 * and the run that starts the Session. `nextRun` decides what a press runs,
 * so a retry picks the kept attempt up and the Node makes no second Session.
 */
export const useNewSession = ({
  onStarted,
  projectId = "",
  projects,
}: {
  readonly onStarted: (session: StartedSession) => void;
  readonly projectId?: string;
  readonly projects: readonly ProjectSummary[];
}): NewSession => {
  const { attempted, draft, handleChange, markAttempted } = useDraft(projectId);
  const form = useForm(draft, projects, attempted);
  const { run, state } = useRun(onStarted);
  const { input } = form;
  const handleSend = useCallback(() => {
    markAttempted();
    if (state.status === "running") return;
    const next = nextRun(keptAttempt(state), input);
    if (next !== undefined) run(next);
  }, [input, markAttempted, run, state]);
  const held =
    state.status === "running" || sessionMayExist(keptAttempt(state));
  return { draft, form, handleChange, handleSend, held, state };
};
