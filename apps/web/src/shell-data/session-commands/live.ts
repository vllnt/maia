"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Effect } from "effect";

import type { Fault } from "../../connection";
import {
  type LiveSource,
  type Loaded,
  makeConfirmLatch,
  shownAgain,
  useCommand,
  useLiveSource,
  useWatched,
  whenShown,
} from "../../host";
import {
  type CommandRun,
  type CommandTools,
  type HarnessCommands,
  isRunBusy,
} from "../../preview-shell/chat-tools";

import {
  type Asked,
  commandControls,
  type CommandParts,
  runOf,
} from "./controls";
import type { CommandPreview } from "./map";
import { type Confirmed, readCommandLists } from "./programs";

type Lists = ReadonlyMap<string, HarnessCommands>;

const NO_LISTS: Lists = new Map();

/**
 * The watched Sessions' lists: every 30 seconds while the page shows, at
 * once when it shows again, and every 3 seconds while a read fails for
 * now, until one answers.
 */
const listsSource = (ids: readonly string[]): LiveSource<Lists, Fault> =>
  ids.length === 0
    ? { onDefect: "offline", read: Effect.succeed(NO_LISTS) }
    : {
        every: "30 seconds",
        onDefect: "offline",
        read: Effect.andThen(whenShown, readCommandLists(ids)),
        retry: "3 seconds",
        wake: shownAgain,
      };

/** The lists a chat shows, and the read they last took in. */
export type Kept = { readonly from?: Lists; readonly lists: Lists };

/** Whether two answers list the same commands, so a read again changes nothing on screen. */
const sameList = (shown: HarnessCommands | undefined, read: HarnessCommands) =>
  shown !== undefined && JSON.stringify(shown) === JSON.stringify(read);

/**
 * A ready read's lists over the last good ones; any other state (a read
 * again for a changed set of Sessions, a fault) keeps them. A read that
 * changes no list keeps the same `lists`, so the chat does not render
 * again for it.
 */
export const keptOf = (kept: Kept, state: Loaded<Lists, Fault>): Kept => {
  if (state.status !== "ready" || state.value === kept.from) return kept;
  const changed = [...state.value].some(
    ([sessionId, list]) => !sameList(kept.lists.get(sessionId), list),
  );
  return {
    from: state.value,
    lists: changed ? new Map([...kept.lists, ...state.value]) : kept.lists,
  };
};

/** Whether the last read of the lists failed, so the page could not check a Session with none yet. */
const failedNow = (state: Loaded<Lists, Fault>): boolean =>
  state.status === "failed" ||
  (state.status === "ready" && state.refreshFault !== undefined);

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
  const listsFailed = failedNow(followed.state);
  const read = useMemo(
    () => ({ lists: next.lists, listsFailed, watch: watchOne }),
    [next.lists, listsFailed, watchOne],
  );
  return { read, refresh: followed.refresh };
};

/** The two latches the presses read (`CommandParts`); `starts` opens again once the shown run is no longer on its way. */
const useLatches = (shown: CommandRun) => {
  const latch = useMemo(() => makeConfirmLatch(), []);
  const starts = useMemo(() => makeConfirmLatch(), []);
  useEffect(() => {
    if (!isRunBusy(shown)) starts.open();
  });
  return { latch, starts };
};

/** The tools over the presses (`commandControls`), with `start` on a Session the caller names. */
const toolsOf = (
  parts: CommandParts,
  shown: CommandRun,
  read: Pick<CommandTools, "lists" | "listsFailed" | "watch">,
): CommandTools => {
  const presses = commandControls(parts, shown);
  return {
    ...presses,
    ...read,
    run: shown,
    start: (sessionId, request) => {
      presses.start({ ...request, sessionId });
    },
  };
};

/**
 * The chat's executor commands: each shown Session's list, and the one run
 * over the composer (`commandControls`). The tools stay the same object
 * while nothing they show changes.
 */
export const useSessionCommands = (): CommandTools => {
  const { read, refresh: onConfirmed } = useCommandLists();
  const preview = useCommand<CommandPreview>();
  const confirm = useCommand<Confirmed>();
  const [asked, setAsked] = useState<Asked>();
  const shown = useMemo(
    () => runOf(asked, preview.state, confirm.state),
    [asked, preview.state, confirm.state],
  );
  const { latch, starts } = useLatches(shown);
  return useMemo(
    () =>
      toolsOf(
        { asked, confirm, latch, onConfirmed, preview, setAsked, starts },
        shown,
        read,
      ),
    [asked, confirm, latch, onConfirmed, preview, read, shown, starts],
  );
};
