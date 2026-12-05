"use client";

import { type RefObject, useCallback, useMemo, useRef, useState } from "react";

import { Effect } from "effect";

import type { Connection, Fault, WriteFailure } from "../../connection";
import {
  type ConfirmLatch,
  type LiveSource,
  type Loaded,
  makeConfirmLatch,
  shownAgain,
  useHost,
  useLiveSource,
  whenShown,
} from "../../host";
import {
  type CommandRequest,
  type CommandRun,
  type HarnessCommands,
  isRunBusy,
} from "../../preview-shell/chat-tools";
import { countedOf } from "../requests";

import {
  type CommandPreview,
  doesOf,
  failureWordsOf,
  isConflict,
  lineOf,
} from "./map";
import {
  confirmUnlessExpired,
  previewCommand,
  readCommandLists,
} from "./programs";

type Lists = ReadonlyMap<string, HarnessCommands>;

const NO_LISTS: Lists = new Map();

/** The watched Sessions' lists: every 30 seconds while the page shows, and at once when it shows again. */
const listsSource = (key: string): LiveSource<Lists, Fault> => {
  const ids = key === "" ? [] : key.split("\n");
  return ids.length === 0
    ? { onDefect: "offline", read: Effect.succeed(NO_LISTS) }
    : {
        every: "30 seconds",
        onDefect: "offline",
        read: Effect.andThen(whenShown, readCommandLists(ids)),
        wake: shownAgain,
      };
};

/** The lists a chat shows, and the read they last took in. */
export type Kept = { readonly from?: Lists; readonly lists: Lists };

/**
 * A ready read's lists over the last good ones; any other state (a read
 * again for a changed set of Sessions, a fault) keeps them, and so does a
 * Session whose own read failed.
 */
export const keptOf = (kept: Kept, state: Loaded<Lists, Fault>): Kept =>
  state.status !== "ready" || state.value === kept.from
    ? kept
    : { from: state.value, lists: new Map([...kept.lists, ...state.value]) };

/**
 * The command list of each Session some chat shows, read while it shows and
 * after a confirmed command (`refreshCommands`), the last good one kept.
 */
export const useCommandLists = () => {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const watchCommands = useCallback((sessionId: string) => {
    setCounts((current) => countedOf(current, [sessionId], 1));
    return () => {
      setCounts((current) => countedOf(current, [sessionId], -1));
    };
  }, []);
  const key = [...counts.keys()].toSorted().join("\n");
  const followed = useLiveSource(useMemo(() => listsSource(key), [key]));
  const [kept, setKept] = useState<Kept>({ lists: NO_LISTS });
  const next = keptOf(kept, followed.state);
  if (next !== kept) setKept(next);
  return {
    commandLists: next.lists,
    refreshCommands: followed.refresh,
    watchCommands,
  };
};

/** What the person asked to run, on which Session. */
export type Asked = CommandRequest & { readonly sessionId: string };

/** The run, the preview a confirmation repeats, the request (to ask again) and the attempt it belongs to. */
export type Run = {
  readonly attempt: number;
  readonly preview?: CommandPreview;
  readonly request?: Asked;
  readonly view: CommandRun;
};

export const IDLE: Run = { attempt: 0, view: { status: "idle" } };

/** What a run's programs need from the screen. */
export type RunContext = {
  readonly attempt: number;
  /** Runs after the Node took a command: the lists read again. */
  readonly onConfirmed: () => void;
  readonly request: Asked;
  /** Shows the Node's answer to this attempt while it still stands. */
  readonly settle: (next: Omit<Run, "attempt">) => void;
  /** Whether this attempt still stands: a cancel or a newer ask drops it. */
  readonly stands: () => boolean;
};

const baseOf = ({ name, sessionId, text }: Asked) => ({
  line: lineOf(name, text),
  sessionId,
});

const settled = (context: RunContext, next: Omit<Run, "attempt">) =>
  Effect.sync(() => {
    context.settle(next);
  });

const failedRun = (request: Asked, failure: WriteFailure) => ({
  request,
  view: {
    ...baseOf(request),
    status: "failed" as const,
    text: failureWordsOf(failure),
  },
});

/** An offer that no longer holds: nothing went, and Ask again previews anew. */
const expiredRun = (request: Asked, preview: CommandPreview) => ({
  preview,
  request,
  view: { ...baseOf(request), status: "expired" as const },
});

/** Confirms the preview: sent (the draft settles and the lists read again), ran out or changed (ask again), or refused. */
export const confirmStep = (
  context: RunContext,
  preview: CommandPreview,
): Effect.Effect<void, never, Connection> => {
  const { onConfirmed, request } = context;
  return Effect.matchEffect(confirmUnlessExpired(preview), {
    onFailure: (failure) =>
      settled(
        context,
        isConflict(failure)
          ? expiredRun(request, preview)
          : { ...failedRun(request, failure), preview },
      ),
    onSuccess: (outcome) =>
      outcome === "expired"
        ? settled(context, expiredRun(request, preview))
        : Effect.andThen(
            settled(context, {
              request,
              view: { ...baseOf(request), status: "done" },
            }),
            Effect.sync(() => {
              request.onDone?.();
              onConfirmed();
            }),
          ),
  });
};

/** After the preview, by the class it names (not the list's): a mutating command waits for Run, one that reads confirms at once. */
const afterPreview = (context: RunContext, preview: CommandPreview) => {
  const { request, stands } = context;
  const base = baseOf(request);
  if (preview.class === "mutating")
    return settled(context, {
      preview,
      request,
      view: { ...base, does: doesOf(request.name), status: "ready" },
    });
  if (!stands()) return Effect.void;
  return Effect.andThen(
    settled(context, {
      preview,
      request,
      view: { ...base, status: "confirming" },
    }),
    confirmStep(context, preview),
  );
};

/** One run from the ask: the preview, then the step its class takes. */
export const runProgram = (
  context: RunContext,
): Effect.Effect<void, never, Connection> => {
  const { request } = context;
  return Effect.matchEffect(
    previewCommand(request.sessionId, request.name, request.text),
    {
      onFailure: (failure) => settled(context, failedRun(request, failure)),
      onSuccess: (preview) => afterPreview(context, preview),
    },
  );
};

/** A new attempt that asks the Node, showing previewing; none while a run is on its way, so a second press sends nothing. */
export const startedOf = (current: Run, request: Asked): Run | undefined =>
  isRunBusy(current.view)
    ? undefined
    : {
        attempt: current.attempt + 1,
        request,
        view: { ...baseOf(request), status: "previewing" },
      };

/**
 * Run on a ready offer: the run shows it confirming and the program sends
 * the confirmation. None before an offer is ready, and none for a second
 * press on the same offer: the latch lets one through until the next ask.
 */
export const confirmOf = (
  run: Run,
  latch: ConfirmLatch,
  contextOf: (attempt: number, request: Asked) => RunContext,
) => {
  const { attempt, preview, request, view } = run;
  if (preview === undefined || request === undefined) return;
  if (view.status !== "ready" || latch.pass() === undefined) return;
  const { line, sessionId } = view;
  return {
    next: { ...run, view: { line, sessionId, status: "confirming" as const } },
    program: confirmStep(contextOf(attempt, request), preview),
  };
};

/** Cancel: drops the attempt, so a late answer never shows. A command on its way stays. */
export const cancelled = (current: Run): Run =>
  current.view.status === "confirming"
    ? current
    : { attempt: current.attempt + 1, view: { status: "idle" } };

/** What the presses need: the run the programs read (`current`) and React shows (`setRun`), the latch and the runtime that forks a program. */
type Presses = {
  readonly current: RefObject<Run>;
  readonly latch: ConfirmLatch;
  readonly onConfirmed: () => void;
  readonly runtime: {
    readonly runFork: (
      program: Effect.Effect<void, never, Connection>,
    ) => unknown;
  };
  readonly setRun: (next: Run) => void;
};

/** Moves the run the presses and programs read, and shows it. */
const showOn = ({ current, setRun }: Presses, next: Run) => {
  current.current = next;
  setRun(next);
};

/** The context of one attempt: its answer shows while no cancel or newer ask moved past it. */
const contextFor =
  (presses: Presses) =>
  (attempt: number, request: Asked): RunContext => ({
    attempt,
    onConfirmed: presses.onConfirmed,
    request,
    settle: (next) => {
      if (presses.current.current.attempt === attempt)
        showOn(presses, { attempt, ...next });
    },
    stands: () => presses.current.current.attempt === attempt,
  });

/** The presses that move the run: ask, ask again, cancel and Run. */
const pressesOf = (presses: Presses) => {
  const { current, latch, runtime } = presses;
  const contextOf = contextFor(presses);
  const start = (request: Asked | undefined) => {
    const next =
      request === undefined ? undefined : startedOf(current.current, request);
    if (next?.request === undefined) return;
    latch.open();
    showOn(presses, next);
    runtime.runFork(runProgram(contextOf(next.attempt, next.request)));
  };
  return {
    askCommandAgain: () => {
      start(current.current.request);
    },
    cancelCommand: () => {
      showOn(presses, cancelled(current.current));
    },
    confirmCommand: () => {
      const step = confirmOf(current.current, latch, contextOf);
      if (step === undefined) return;
      showOn(presses, step.next);
      runtime.runFork(step.program);
    },
    startCommand: (sessionId: string, asked: CommandRequest) => {
      start({ ...asked, sessionId });
    },
  };
};

/**
 * The one command run of the chat: preview, then a mutating command's Run
 * or the confirmation at once of a command that reads, then the Node's
 * answer. The presses read the run from a ref, never the render.
 */
export const useCommandRun = (onConfirmed: () => void) => {
  const { runtime } = useHost();
  const [run, setRun] = useState<Run>(IDLE);
  const current = useRef<Run>(IDLE);
  const latch = useRef(makeConfirmLatch());
  const presses = () =>
    pressesOf({
      current,
      latch: latch.current,
      onConfirmed,
      runtime,
      setRun,
    });
  return {
    askCommandAgain: () => {
      presses().askCommandAgain();
    },
    cancelCommand: () => {
      presses().cancelCommand();
    },
    commandRun: run.view,
    confirmCommand: () => {
      presses().confirmCommand();
    },
    startCommand: (sessionId: string, asked: CommandRequest) => {
      presses().startCommand(sessionId, asked);
    },
  };
};
