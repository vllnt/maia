"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Effect } from "effect";

import type { Fault } from "../../connection";
import {
  type Command,
  type CommandState,
  type ConfirmLatch,
  type LiveSource,
  type Loaded,
  makeConfirmLatch,
  shownAgain,
  useCommand,
  useLiveSource,
  whenShown,
} from "../../host";
import {
  type CommandRequest,
  type CommandRun,
  type CommandTools,
  type HarnessCommands,
  isRunBusy,
} from "../../preview-shell/chat-tools";
import { useWatched } from "../requests";

import { type CommandPreview, doesOf, lineOf } from "./map";
import {
  type Confirmed,
  offerOf,
  readCommandLists,
  sendOffer,
} from "./programs";

type Lists = ReadonlyMap<string, HarnessCommands>;

const NO_LISTS: Lists = new Map();

/** The watched Sessions' lists: every 30 seconds while the page shows, and at once when it shows again. */
const listsSource = (ids: readonly string[]): LiveSource<Lists, Fault> =>
  ids.length === 0
    ? { onDefect: "offline", read: Effect.succeed(NO_LISTS) }
    : {
        every: "30 seconds",
        onDefect: "offline",
        read: Effect.andThen(whenShown, readCommandLists(ids)),
        wake: shownAgain,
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
 * after a confirmed command (`refresh`), the last good one kept.
 */
const useCommandLists = () => {
  const { ids, watch } = useWatched();
  const followed = useLiveSource(useMemo(() => listsSource(ids), [ids]));
  const [kept, setKept] = useState<Kept>({ lists: NO_LISTS });
  const next = keptOf(kept, followed.state);
  if (next !== kept) setKept(next);
  const watchOne = useCallback(
    (sessionId: string) => watch([sessionId]),
    [watch],
  );
  return { lists: next.lists, refresh: followed.refresh, watch: watchOne };
};

/** What the person asked to run, on which Session. */
export type Asked = CommandRequest & { readonly sessionId: string };

const IDLE_RUN: CommandRun = { status: "idle" };

/**
 * The run over the composer, from the ask, its preview and its
 * confirmation. The class the preview names wins: a mutating command waits
 * for Run, one that reads shows confirming until its confirmation answers.
 */
export const runOf = (
  asked: Asked | undefined,
  preview: CommandState<CommandPreview>,
  confirm: CommandState<Confirmed>,
): CommandRun => {
  if (asked === undefined) return IDLE_RUN;
  const base = {
    line: lineOf(asked.name, asked.text),
    sessionId: asked.sessionId,
  };
  if (confirm.status === "running") return { ...base, status: "confirming" };
  if (confirm.status === "done")
    return { ...base, status: confirm.value === "sent" ? "done" : "expired" };
  if (confirm.status === "failed")
    return { ...base, status: "failed", text: confirm.text };
  if (preview.status === "running") return { ...base, status: "previewing" };
  if (preview.status === "failed")
    return { ...base, status: "failed", text: preview.text };
  if (preview.status === "idle") return IDLE_RUN;
  return preview.value.class === "mutating"
    ? { ...base, does: doesOf(asked.name), status: "ready" }
    : { ...base, status: "confirming" };
};

/** What the presses read: the ask, its preview and confirmation, the latches and what follows a sent command. */
type Run = {
  readonly asked?: Asked;
  readonly confirm: Command<Confirmed>;
  readonly latch: ConfirmLatch;
  readonly onConfirmed: () => void;
  readonly preview: Command<CommandPreview>;
  readonly setAsked: (asked: Asked) => void;
  /** Lets one start through until the run shows settled again, so a second press before the page renders sends nothing. */
  readonly starts: ConfirmLatch;
};

/** Sends the offer once; a command the Node took settles the draft and reads the lists again. */
const sendOf =
  ({ confirm, onConfirmed }: Run) =>
  (offer: CommandPreview, asked: Asked) => {
    confirm.run(sendOffer(offer), (outcome) => {
      if (outcome !== "sent") return;
      asked.onDone?.();
      onConfirmed();
    });
  };

/**
 * A new ask previews; one that reads goes on at once. None while a run is
 * on its way, so a second press sends nothing; a cancel drops the preview's
 * answer (`useCommand`), so a dropped command that reads never goes.
 */
const startOf = (run: Run) => (asked: Asked) => {
  if (run.starts.pass() === undefined) return;
  run.latch.open();
  run.confirm.reset();
  run.setAsked(asked);
  run.preview.run(offerOf(asked), (offer) => {
    if (offer.class !== "mutating") sendOf(run)(offer, asked);
  });
};

/** Run on a ready offer: it goes once per offer (the latch, which a new ask opens). */
const confirmOf = (run: Run, shown: CommandRun) => () => {
  const { asked, latch, preview } = run;
  const { state } = preview;
  if (shown.status !== "ready" || state.status !== "done") return;
  if (asked !== undefined && latch.pass() !== undefined)
    sendOf(run)(state.value, asked);
};

/** Cancel drops the run, except a command on its way. */
const cancelOf =
  ({ confirm, preview }: Run, shown: CommandRun) =>
  () => {
    if (shown.status === "confirming") return;
    preview.reset();
    confirm.reset();
  };

/** The confirm latch, and the start latch, which opens again once the shown run is no longer on its way. */
const useLatches = (shown: CommandRun) => {
  const latch = useMemo(() => makeConfirmLatch(), []);
  const starts = useMemo(() => makeConfirmLatch(), []);
  useEffect(() => {
    if (!isRunBusy(shown)) starts.open();
  });
  return { latch, starts };
};

/**
 * The chat's executor commands: each shown Session's list, and the one run
 * over the composer: preview, then a mutating command's Run or the
 * confirmation at once of a command that reads, then the Node's answer. Run
 * goes once per offer (the latch); Cancel drops the run, except a command
 * on its way.
 */
export const useSessionCommands = (): CommandTools => {
  const { lists, refresh: onConfirmed, watch } = useCommandLists();
  const preview = useCommand<CommandPreview>();
  const confirm = useCommand<Confirmed>();
  const [asked, setAsked] = useState<Asked>();
  const shown = runOf(asked, preview.state, confirm.state);
  const latches = useLatches(shown);
  const run: Run = {
    asked,
    confirm,
    onConfirmed,
    preview,
    setAsked,
    ...latches,
  };
  const start = startOf(run);
  return {
    askAgain: () => {
      if (asked !== undefined) start(asked);
    },
    cancel: cancelOf(run, shown),
    confirm: confirmOf(run, shown),
    lists,
    run: shown,
    start: (sessionId, request) => {
      start({ ...request, sessionId });
    },
    watch,
  };
};
