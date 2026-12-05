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
import { type Confirmed, NO_COMMANDS, readCommandLists } from "./programs";

type Lists = ReadonlyMap<string, HarnessCommands>;

/** One read of the watched Sessions' lists: `undefined` for a Session whose read failed for now. */
type Read = ReadonlyMap<string, HarnessCommands | undefined>;

const NO_LISTS: Lists = new Map();

/** The watched Sessions' lists: every 30 seconds while the page shows, and at once when it shows again. */
const listsSource = (ids: readonly string[]): LiveSource<Read, Fault> =>
  ids.length === 0
    ? { onDefect: "offline", read: Effect.succeed(NO_LISTS) }
    : {
        every: "30 seconds",
        onDefect: "offline",
        read: Effect.andThen(whenShown, readCommandLists(ids)),
        wake: shownAgain,
      };

/** The lists a chat shows, and the read they last took in. */
export type Kept = { readonly from?: Read; readonly lists: Lists };

/**
 * A ready read's lists over the last good ones; any other state (a read
 * again for a changed set of Sessions, a fault) keeps them. A Session
 * whose own read failed keeps its last good list, or lists none to run on
 * its first answer, so Send never waits on a list that does not come.
 */
export const keptOf = (kept: Kept, state: Loaded<Read, Fault>): Kept => {
  if (state.status !== "ready" || state.value === kept.from) return kept;
  const lists = new Map(kept.lists);
  state.value.forEach((list, sessionId) => {
    if (list !== undefined) lists.set(sessionId, list);
    else if (!lists.has(sessionId)) lists.set(sessionId, NO_COMMANDS);
  });
  return { from: state.value, lists };
};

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
  { lists, watch }: Pick<CommandTools, "lists" | "watch">,
): CommandTools => {
  const presses = commandControls(parts, shown);
  return {
    ...presses,
    lists,
    run: shown,
    start: (sessionId, request) => {
      presses.start({ ...request, sessionId });
    },
    watch,
  };
};

/**
 * The chat's executor commands: each shown Session's list, and the one run
 * over the composer (`commandControls`). The tools stay the same object
 * while nothing they show changes.
 */
export const useSessionCommands = (): CommandTools => {
  const { lists, refresh: onConfirmed, watch } = useCommandLists();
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
        { lists, watch },
      ),
    [asked, confirm, latch, lists, onConfirmed, preview, shown, starts, watch],
  );
};
