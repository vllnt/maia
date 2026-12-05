"use client";

import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import { Effect, Option } from "effect";

import type { Connection, Fault, WriteFailure } from "../../connection";
import {
  HostProvider,
  type LiveSource,
  useHost,
  useLiveSource,
} from "../../host";
import {
  type CodeHostConnection,
  type PrBadge,
  type ReviewBook,
  ReviewBookProvider,
  type ReviewWrite,
  type SessionReview,
} from "../../preview-shell/review";

import { keptAfter, shownOf } from "./kept";
import {
  linkPullRequest,
  makeReadingSessions,
  readConnections,
  readRowPullRequests,
  readSessionReview,
  sendMessage,
  unlinkPullRequest,
  watchPullRequest,
} from "./programs";

/** How often a Session in view reads again: a finished turn's changes show within this, until the Node pushes them. */
const FOLLOW_EVERY = "10 seconds";
/** How often the listed rows' pull requests read again. */
const ROWS_EVERY = "30 seconds";

type Reviews = ReadonlyMap<string, SessionReview>;
type Prs = ReadonlyMap<string, readonly PrBadge[]>;

const NOTHING: Effect.Effect<ReadonlyMap<string, never>> = Effect.succeed(
  new Map<string, never>(),
);

/** The ids with `step` added to their counts; an id at 0 leaves. */
const countedOf = (
  counts: ReadonlyMap<string, number>,
  ids: readonly string[],
  step: -1 | 1,
): ReadonlyMap<string, number> => {
  const next = new Map(counts);
  ids.forEach((id) => {
    const count = (next.get(id) ?? 0) + step;
    if (count > 0) next.set(id, count);
    else next.delete(id);
  });
  return next;
};

/** The ids some surface shows, in a stable order, so the same set reads nothing again. */
const useCounted = () => {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const watch = useCallback((ids: readonly string[]) => {
    setCounts((current) => countedOf(current, ids, 1));
    return () => {
      setCounts((current) => countedOf(current, ids, -1));
    };
  }, []);
  const key = [...counts.keys()].toSorted().join("\n");
  const ids = useMemo(() => (key === "" ? [] : key.split("\n")), [key]);
  return { ids, watch };
};

/** A followed read that keeps its last answer while a new set of ids reads, so the panes never blank, and forgets it once a read fails (`keptAfter`, `shownOf`). */
const useKept = <TValue,>(source: LiveSource<TValue, Fault>) => {
  const followed = useLiveSource(source);
  const [kept, setKept] = useState<TValue>();
  const next = keptAfter(followed.state, kept);
  // A new state replaces the kept value as the page renders, not after it.
  if (next !== kept) setKept(next);
  return { refresh: followed.refresh, value: shownOf(followed.state, next) };
};

const useReads = (
  followedIds: readonly string[],
  rowIds: readonly string[],
) => {
  const reading = useMemo(() => makeReadingSessions(), []);
  const reviews = useKept<Reviews>(
    useMemo(
      () => ({
        every: FOLLOW_EVERY,
        onDefect: "offline",
        read:
          followedIds.length === 0
            ? NOTHING
            : Effect.forEach(
                followedIds,
                (id) =>
                  Effect.map(
                    readSessionReview(id, reading),
                    (review) => [id, review] as const,
                  ),
                { concurrency: "unbounded" },
              ).pipe(Effect.map((entries) => new Map(entries))),
      }),
      [followedIds, reading],
    ),
  );
  const rows = useKept<Prs>(
    useMemo(
      () => ({
        every: ROWS_EVERY,
        onDefect: "offline",
        read: rowIds.length === 0 ? NOTHING : readRowPullRequests(rowIds),
      }),
      [rowIds],
    ),
  );
  const anyFollowed = followedIds.length > 0;
  const connections = useKept<Option.Option<readonly CodeHostConnection[]>>(
    useMemo(
      () => ({
        onDefect: "offline",
        read: anyFollowed
          ? readConnections.pipe(Effect.option)
          : Effect.succeed(Option.none()),
      }),
      [anyFollowed],
    ),
  );
  return { connections, reviews, rows };
};

/** A watch the person set, shown until the Node's link moves past the revision the person saw. */
type Override = { readonly revision: string; readonly watching: boolean };

const withOverrides = (
  prs: readonly PrBadge[],
  overrides: ReadonlyMap<string, Override>,
): readonly PrBadge[] =>
  prs.map((pr) => {
    const override = overrides.get(pr.linkId);
    return override?.revision === pr.revision
      ? { ...pr, watching: override.watching }
      : pr;
  });

/** The pull requests by Session: the rows' reads, then the followed Sessions' newer ones, with the person's watches on top. */
const pullRequestsOf = (
  rows: Prs | undefined,
  reviews: Reviews | undefined,
  overrides: ReadonlyMap<string, Override>,
): Prs => {
  const merged = new Map(rows);
  reviews?.forEach(({ pullRequests }, id) => {
    if (pullRequests.status === "ready") merged.set(id, pullRequests.value);
  });
  return new Map(
    [...merged].map(
      ([id, prs]) => [id, withOverrides(prs, overrides)] as const,
    ),
  );
};

const reviewsOf = (reviews: Reviews | undefined, prs: Prs): Reviews =>
  new Map(
    [...(reviews ?? [])].map(([id, review]) => {
      const own = prs.get(id);
      return [
        id,
        review.pullRequests.status === "ready" && own !== undefined
          ? { ...review, pullRequests: { status: "ready", value: own } }
          : review,
      ] as const;
    }),
  );

type Put = (key: string, write?: ReviewWrite) => void;

/** Each write in flight or refused, by key. */
const useWriteStates = () => {
  const [writes, setWrites] = useState<ReadonlyMap<string, ReviewWrite>>(
    () => new Map(),
  );
  const put = useCallback<Put>((key, write) => {
    setWrites((current) => {
      const next = new Map(current);
      if (write === undefined) next.delete(key);
      else next.set(key, write);
      return next;
    });
  }, []);
  return { put, writes };
};

/** The watch switch: shown at once, undone on a refusal. */
const useWatch = (put: Put, refresh: () => void) => {
  const { runtime } = useHost();
  const [overrides, setOverrides] = useState<ReadonlyMap<string, Override>>(
    () => new Map(),
  );
  const setWatching = useCallback<ReviewBook["setWatching"]>(
    (pr, watching) => {
      const key = `watch:${pr.linkId}`;
      setOverrides((current) =>
        new Map(current).set(pr.linkId, { revision: pr.revision, watching }),
      );
      put(key, { status: "sending" });
      runtime.runFork(
        Effect.matchEffect(watchPullRequest(pr, watching), {
          onFailure: ({ text }) =>
            Effect.sync(() => {
              setOverrides((current) => {
                const next = new Map(current);
                next.delete(pr.linkId);
                return next;
              });
              put(key, { status: "failed", text });
            }),
          onSuccess: ({ link }) =>
            Effect.sync(() => {
              // The answer's revision is the link's next one: keep the watch shown until the read catches up.
              setOverrides((current) =>
                new Map(current).set(pr.linkId, {
                  revision: link.revision,
                  watching: link.watching,
                }),
              );
              put(key);
              refresh();
            }),
        }),
      );
    },
    [put, refresh, runtime],
  );
  return { overrides, setWatching };
};

/** Link and unlink: each shows as sending under its key, keeps the Node's words on a refusal, and reads again once done. */
const useLinks = (put: Put, refresh: () => void) => {
  const { runtime } = useHost();
  const run = useCallback(
    (key: string, write: Effect.Effect<unknown, WriteFailure, Connection>) => {
      put(key, { status: "sending" });
      runtime.runFork(
        Effect.matchEffect(write, {
          onFailure: ({ text }) =>
            Effect.sync(() => {
              put(key, { status: "failed", text });
            }),
          onSuccess: () =>
            Effect.sync(() => {
              put(key);
              refresh();
            }),
        }),
      );
    },
    [put, refresh, runtime],
  );
  const link = useCallback<ReviewBook["link"]>(
    (sessionId, connectionId, ref) => {
      run(`link:${sessionId}`, linkPullRequest(sessionId, connectionId, ref));
    },
    [run],
  );
  const unlink = useCallback<ReviewBook["unlink"]>(
    (pr) => {
      run(`unlink:${pr.linkId}`, unlinkPullRequest(pr));
    },
    [run],
  );
  return { link, unlink };
};

/** The writes: a message, a watch, a link and an unlink. */
const useWrites = (refresh: () => void) => {
  const { runtime } = useHost();
  const { put, writes } = useWriteStates();
  const { overrides, setWatching } = useWatch(put, refresh);
  const { link, unlink } = useLinks(put, refresh);
  const send = useCallback<ReviewBook["send"]>(
    (sessionId, text, onFailure) => {
      runtime.runFork(
        Effect.matchEffect(sendMessage(sessionId, text), {
          onFailure: (failure) =>
            Effect.sync(() => {
              onFailure(failure.text);
            }),
          onSuccess: () => Effect.sync(refresh),
        }),
      );
    },
    [refresh, runtime],
  );
  return { link, overrides, send, setWatching, unlink, writes };
};

/** The connections the Node lists to this browser, or nothing when it does not list them. */
const connectionsOf = (
  read?: Option.Option<readonly CodeHostConnection[]>,
): { readonly connections?: readonly CodeHostConnection[] } =>
  read === undefined || Option.isNone(read) ? {} : { connections: read.value };

/** One refresh for both reads, so a write shows on every surface. */
const useRefresh = (reviews: () => void, rows: () => void) =>
  useCallback(() => {
    reviews();
    rows();
  }, [reviews, rows]);

const useBook = (): ReviewBook => {
  const { ids: followedIds, watch: followIds } = useCounted();
  const { ids: rowIds, watch: watchRows } = useCounted();
  const reads = useReads(followedIds, rowIds);
  const follow = useCallback(
    (sessionId: string) => followIds([sessionId]),
    [followIds],
  );
  const refresh = useRefresh(reads.reviews.refresh, reads.rows.refresh);
  const { link, overrides, send, setWatching, unlink, writes } =
    useWrites(refresh);
  const connections = reads.connections.value;
  const reviews = reads.reviews.value;
  const rows = reads.rows.value;
  return useMemo(() => {
    const pullRequests = pullRequestsOf(rows, reviews, overrides);
    return {
      ...connectionsOf(connections),
      follow,
      link,
      pullRequests,
      refresh,
      reviews: reviewsOf(reviews, pullRequests),
      send,
      setWatching,
      unlink,
      watchRows,
      writes,
    };
  }, [
    connections,
    follow,
    link,
    overrides,
    refresh,
    reviews,
    rows,
    send,
    setWatching,
    unlink,
    watchRows,
    writes,
  ]);
};

/** Builds the book in the page's runtime and hands it up; it renders nothing. */
const BookSource = memo(function BookSource({
  onBook,
}: {
  readonly onBook: (book: ReviewBook) => void;
}) {
  const book = useBook();
  useEffect(() => {
    onBook(book);
  }, [book, onBook]);
  return null;
});

/**
 * The shell's review book on the signed-in Node: the changes (`session.diff`)
 * and pull requests (`pr.status`) of the Sessions in view, and the writes on
 * them (`turn.send`, `pr.watch`, `pr.link`, `pr.unlink`). Like the request book, it sits
 * beside the page's connection, so connecting never mounts the shell again.
 */
export const LiveReviewBook = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [book, setBook] = useState<ReviewBook>();
  return (
    <>
      <HostProvider fallback={null}>
        <BookSource onBook={setBook} />
      </HostProvider>
      <ReviewBookProvider {...(book === undefined ? {} : { book })}>
        {children}
      </ReviewBookProvider>
    </>
  );
};
