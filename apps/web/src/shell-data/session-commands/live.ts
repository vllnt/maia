"use client";

import { type RefObject, useCallback, useMemo, useRef, useState } from "react";

import { Effect } from "effect";

import type { Connection, Fault, WriteFailure } from "../../connection";
import {
  type ConfirmLatch,
  type LiveSource,
  makeConfirmLatch,
  shownAgain,
  useHost,
  useLiveSource,
  whenShown,
} from "../../host";
import type {
  CommandRequest,
  CommandRun,
  HarnessCommands,
} from "../../preview-shell/chat-tools";
import { countedOf } from "../requests";

import { type CommandPreview, doesOf, failureWordsOf, lineOf } from "./map";
import {
  type Confirmed,
  confirmUnlessExpired,
  makeCommandCache,
  previewCommand,
  readCommandLists,
} from "./programs";

type Lists = ReadonlyMap<string, HarnessCommands>;

/** How often a shown Session's command list reads again. */
const EVERY = "30 seconds";
const NO_LISTS: Lists = new Map();

/** The live source of the watched Sessions' lists: every 30 seconds while the page shows, and at once when it shows again. */
const listsSource = (
  key: string,
  cache: ReturnType<typeof makeCommandCache>,
): LiveSource<Lists, Fault> => {
  const ids = key === "" ? [] : key.split("\n");
  return ids.length === 0
    ? { onDefect: "offline", read: Effect.succeed(NO_LISTS) }
    : {
        every: EVERY,
        onDefect: "offline",
        read: Effect.andThen(whenShown, readCommandLists(ids, cache)),
        wake: shownAgain,
      };
};

/**
 * The command list of each Session some chat shows, read while it shows and
 * after a confirmed command (`refreshCommands`). A read that fails keeps
 * the Session's last good list.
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
  const cache = useMemo(() => makeCommandCache(), []);
  const source = useMemo(() => listsSource(key, cache), [cache, key]);
  const followed = useLiveSource(source);
  const commandLists =
    followed.state.status === "ready" ? followed.state.value : NO_LISTS;
  return { commandLists, refreshCommands: followed.refresh, watchCommands };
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

/** Settles the Node's answer to one attempt while that attempt still stands. */
export type Settle = (attempt: number, next: Omit<Run, "attempt">) => void;

/** What a run's programs need from the screen. */
export type RunContext = {
  readonly attempt: number;
  /** Runs after the Node took a command: the lists read again. */
  readonly onConfirmed: () => void;
  readonly request: Asked;
  readonly settle: Settle;
  /** Whether this attempt still stands: a cancel or a newer ask drops it. */
  readonly stands: () => boolean;
};

const baseOf = ({ name, sessionId, text }: Asked) => ({
  line: lineOf(name, text),
  sessionId,
});

const settled = (context: RunContext, next: Omit<Run, "attempt">) =>
  Effect.sync(() => {
    context.settle(context.attempt, next);
  });

const failedRun = (request: Asked, failure: WriteFailure) => ({
  request,
  view: {
    ...baseOf(request),
    status: "failed" as const,
    text: failureWordsOf(failure),
  },
});

/** The run once the Node answered a confirmation: sent, or an offer that ran out with nothing sent. */
export const confirmedRun = (
  request: Asked,
  preview: CommandPreview,
  outcome: Confirmed,
): Omit<Run, "attempt"> =>
  outcome === "expired"
    ? { preview, request, view: { ...baseOf(request), status: "expired" } }
    : { request, view: { ...baseOf(request), status: "done" } };

/** Confirms the preview: sent (the draft empties and the lists read again), expired or refused. */
export const confirmStep = (
  context: RunContext,
  preview: CommandPreview,
): Effect.Effect<void, never, Connection> => {
  const { onConfirmed, request } = context;
  return Effect.matchEffect(confirmUnlessExpired(preview), {
    onFailure: (failure) =>
      settled(context, { ...failedRun(request, failure), preview }),
    onSuccess: (outcome) =>
      Effect.andThen(
        settled(context, confirmedRun(request, preview, outcome)),
        outcome === "sent"
          ? Effect.sync(() => {
              request.onDone?.();
              onConfirmed();
            })
          : Effect.void,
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

/** The run React shows, and the attempt that stands now, which a program reads to tell a dropped attempt. */
const useRunState = () => {
  const [run, setRun] = useState<Run>(IDLE);
  const current = useRef(0);
  const settle = useCallback<Settle>((attempt, next) => {
    setRun((shown) =>
      shown.attempt === attempt ? { attempt, ...next } : shown,
    );
  }, []);
  const show = useCallback((next: Run) => {
    current.current = next.attempt;
    setRun(next);
  }, []);
  return { current, run, settle, show };
};

/** The context of one attempt, which stands while no cancel or newer ask moved past it. */
const useContextOf = (
  current: RefObject<number>,
  settle: Settle,
  onConfirmed: () => void,
) =>
  useCallback(
    (attempt: number, request: Asked): RunContext => ({
      attempt,
      onConfirmed,
      request,
      settle,
      stands: () => current.current === attempt,
    }),
    [current, onConfirmed, settle],
  );

/** The run, and the start of an attempt: a new attempt shows previewing and its program asks the Node. */
const useStartedRun = (onConfirmed: () => void) => {
  const { runtime } = useHost();
  const { current, run, settle, show } = useRunState();
  const latch = useRef(makeConfirmLatch());
  const contextOf = useContextOf(current, settle, onConfirmed);
  const start = (request: Asked) => {
    const attempt = current.current + 1;
    latch.current.open();
    show({
      attempt,
      request,
      view: { ...baseOf(request), status: "previewing" },
    });
    runtime.runFork(runProgram(contextOf(attempt, request)));
  };
  return { contextOf, latch, run, runtime, show, start };
};

/**
 * The one command run of the chat: preview, then a mutating command's Run
 * or the confirmation at once of a command that reads, then the Node's answer.
 * The run drops an answer that arrives after Cancel or a newer ask; a Run
 * after the offer ran out sends nothing and offers to ask again.
 */
export const useCommandRun = (onConfirmed: () => void) => {
  const { contextOf, latch, run, runtime, show, start } =
    useStartedRun(onConfirmed);
  const { request, view } = run;
  return {
    askCommandAgain: () => {
      if (request !== undefined) start(request);
    },
    cancelCommand: () => {
      show(cancelled(run));
    },
    commandRun: view,
    confirmCommand: () => {
      const step = confirmOf(run, latch.current, contextOf);
      if (step === undefined) return;
      show(step.next);
      runtime.runFork(step.program);
    },
    startCommand: (sessionId: string, asked: CommandRequest) => {
      start({ ...asked, sessionId });
    },
  };
};
