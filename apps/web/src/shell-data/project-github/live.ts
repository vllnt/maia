"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Clock, Effect, Ref } from "effect";

import {
  type Connection,
  type Fault,
  FAULT_MESSAGES,
  type WriteFailure,
} from "../../connection";
import {
  type CommandState,
  type LiveSource,
  useCommand,
  useFollowed,
  useLiveSource,
} from "../../host";
import {
  appendPage,
  type GithubAccessAnswer,
  type GithubAccessRead,
  type GithubList,
  type GithubListRead,
  type GithubQuery,
  type GithubWorkspaceRead,
  type MoreState,
  queryKeyOf,
} from "../../preview-shell/project-github";

import {
  readGithubAccess,
  readGithubList,
  readProjectWorkspace,
  refreshable,
} from "./programs";

/** The wait after a settled answer before the next read: the Node answers from memory for 30 seconds, then reads GitHub behind its answer. */
const EVERY = "30 seconds";

/** The wait before the next read when the Node answered from memory and still reads GitHub (`refreshing`). */
const RETRY = "2 seconds";

/** A read the person can force: `forced` makes its next run ask GitHub now. */
type Refreshing<TValue> = {
  readonly forced: Ref.Ref<boolean>;
  readonly read: Effect.Effect<TValue, Fault, Connection>;
};

const refreshingOf = <TValue>(
  read: (refresh: boolean) => Effect.Effect<TValue, Fault, Connection>,
): Refreshing<TValue> => {
  const forced = Ref.makeUnsafe(false);
  return { forced, read: refreshable(forced, read) };
};

/** An answer from the Node's memory, with GitHub still read behind it, needs another read soon. */
const unsettled = ({ refreshing }: GithubAccessAnswer) => refreshing;

/**
 * Follows a read: again every `EVERY`, and every `RETRY` while the Node says
 * it still reads GitHub. `refresh` makes the next read ask GitHub
 * now, and reads at once.
 */
const useRefreshing = <TValue extends GithubAccessAnswer>({
  forced,
  read,
}: Refreshing<TValue>) => {
  const { refresh: readAgain, state } = useFollowed(read, "offline", {
    every: EVERY,
    retry: RETRY,
    unsettled,
  });
  const refresh = useCallback(() => {
    Effect.runSync(Ref.set(forced, true));
    readAgain();
  }, [forced, readAgain]);
  return { refresh, state };
};

/** Whether Maia may read the Workspace's repository, read again while the tab shows. */
export const useLiveGithubAccess = (workspaceId: string): GithubAccessRead => {
  const refreshing = useMemo(
    () => refreshingOf((refresh) => readGithubAccess(workspaceId, refresh)),
    [workspaceId],
  );
  const { refresh, state } = useRefreshing(refreshing);
  if (state.status === "ready")
    return { answer: state.value, refresh, status: "ready" };
  if (state.status === "failed")
    return {
      retry: refresh,
      status: "failed",
      text: FAULT_MESSAGES[state.fault],
    };
  return { status: "loading" };
};

/** The Project's Workspace the tab reads, read once and again while the Node does not answer. */
export const useLiveGithubWorkspace = (
  projectId: string,
): GithubWorkspaceRead => {
  const read = useMemo(() => readProjectWorkspace(projectId), [projectId]);
  const { refresh, state } = useFollowed(read, "offline", { retry: RETRY });
  if (state.status === "ready")
    return {
      status: "ready",
      ...(state.value === undefined ? {} : { workspaceId: state.value }),
    };
  if (state.status === "failed")
    return {
      retry: refresh,
      status: "failed",
      text: FAULT_MESSAGES[state.fault],
    };
  return { status: "loading" };
};

const NO_PAGES: readonly GithubList[] = [];

const failureOf = (fault: Fault): WriteFailure => ({
  text: FAULT_MESSAGES[fault],
});

const moreOf = (state: CommandState<GithubList>): MoreState => {
  if (state.status === "running") return { status: "loading" };
  if (state.status === "failed") return { status: "failed", text: state.text };
  return { status: "idle" };
};

/** The pages "Load more" added to the list a scope names. */
type Held = {
  readonly pages: readonly GithubList[];
  readonly scope: string;
};

/** The held pages of `scope`, with `page` after them; pages held for another scope do not carry over. */
const withPage =
  (scope: string, page: GithubList) =>
  (held: Held): Held => ({
    pages: [...(held.scope === scope ? held.pages : NO_PAGES), page],
    scope,
  });

/**
 * The pages "Load more" added after the first, for the list `scope` names.
 * Another scope starts with none, and coming back to a scope starts it again
 * too: the tab reads its first page anew, and pages after an older
 * first page would not follow it.
 */
const useMorePages = (workspaceId: string, query: GithubQuery) => {
  const scope = `${workspaceId}:${queryKeyOf(query)}`;
  const [held, setHeld] = useState<Held>({ pages: NO_PAGES, scope });
  if (held.scope !== scope) setHeld({ pages: NO_PAGES, scope });
  const { reset, run, state } = useCommand<GithubList>();
  useEffect(() => {
    reset();
  }, [reset, scope]);
  return {
    /** Drops the held pages and any page still loading, whose cursor follows the old first page. */
    clear: () => {
      reset();
      setHeld({ pages: NO_PAGES, scope });
    },
    loadMore: (afterCursor: string) => {
      run(
        readGithubList(workspaceId, query, { afterCursor }).pipe(
          Effect.mapError(failureOf),
        ),
        (page) => {
          setHeld(withPage(scope, page));
        },
      );
    },
    more: moreOf(state),
    pages: held.scope === scope ? held.pages : NO_PAGES,
  };
};

/** The first page of a list, read again while the tab shows. */
const useFirstPage = (
  workspaceId: string,
  { draft, kind, mine, state }: GithubQuery,
) => {
  const refreshing = useMemo(
    () =>
      refreshingOf((refresh) =>
        readGithubList(workspaceId, { draft, kind, mine, state }, { refresh }),
      ),
    [draft, kind, mine, state, workspaceId],
  );
  return useRefreshing(refreshing);
};

/**
 * One list of the repository: its first page and the pages "Load more" added
 * after it. Changing the query or the Workspace starts a new list with none
 * of the old pages.
 */
export const useLiveGithubList = (
  workspaceId: string,
  query: GithubQuery,
): GithubListRead => {
  const { refresh, state: first } = useFirstPage(workspaceId, query);
  const more = useMorePages(workspaceId, query);
  if (first.status === "failed")
    return {
      retry: refresh,
      status: "failed",
      text: FAULT_MESSAGES[first.fault],
    };
  if (first.status === "loading") return { status: "loading" };
  const list = more.pages.reduce(appendPage, first.value);
  const { nextCursor } = list;
  return {
    list,
    loadMore: () => {
      if (nextCursor !== undefined) more.loadMore(nextCursor);
    },
    more: more.more,
    refresh: () => {
      more.clear();
      refresh();
    },
    status: "ready",
  };
};

/** The clock, read every second, so "Updated 12 s ago" counts on. */
const CLOCK: LiveSource<number, Fault> = {
  every: "1 second",
  onDefect: "offline",
  read: Clock.currentTimeMillis,
};

export const useLiveGithubNow = (): number | undefined => {
  const { state } = useLiveSource(CLOCK);
  return state.status === "ready" ? state.value : undefined;
};
