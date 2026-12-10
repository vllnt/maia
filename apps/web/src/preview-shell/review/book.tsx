"use client";

import { createContext, type ReactNode, use, useEffect } from "react";

import type { ChangesView } from "../dock";
import { changeSlot } from "../node-flow";

import type { PrBadge, PullRequestRef } from "./pull-request";

/** One read of the review book: under way, refused or failed (with the words to show), or its value. */
export type ReviewRead<TValue> =
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "loading" }
  /** The Session has no worktree, so no change or pull request to read. */
  | { readonly status: "none" }
  | { readonly status: "ready"; readonly value: TValue };

/** What the book holds for a Session a pane or header follows. */
export type SessionReview = {
  readonly changes: ReviewRead<ChangesView>;
  readonly pullRequests: ReviewRead<readonly PrBadge[]>;
};

/** A code-host connection the Node reads pull requests with (`connection.github.show`). */
export type CodeHostConnection = { readonly id: string; readonly name: string };

/** A write the book runs for a person, while it runs and after it failed. */
export type ReviewWrite =
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "sending" };

/**
 * The review state of the Sessions in view, and the writes on them. A live
 * page fills it from the Node; without one the panes show the frame's own
 * data. Reads follow while something shows them, so polling can give way to
 * a pushed stream without touching the views.
 */
export type ReviewBook = {
  /** The Node's code-host connections; absent until read or when the Node refuses the read. */
  readonly connections?: readonly CodeHostConnection[];
  /** Follows one Session's changes and pull requests while the returned stop has not run. */
  readonly follow: (sessionId: string) => () => void;
  /** Links an existing pull request to the Session (`pr.link`): through the named code-host connection, or the host's signed-in `gh` without one. */
  readonly link: (
    sessionId: string,
    connectionId: string | undefined,
    ref: PullRequestRef,
  ) => void;
  /** The pull requests of every followed or watched Session, by Session id. */
  readonly pullRequests: ReadonlyMap<string, readonly PrBadge[]>;
  /** Reads the followed Sessions again now, as after a turn ends. */
  readonly refresh: () => void;
  /** The followed Sessions' state, by Session id. */
  readonly reviews: ReadonlyMap<string, SessionReview>;
  /** Sends one message to the Session (`turn.send`): it starts a turn, or queues behind the running one. `onFailure` gets the Node's words. */
  readonly send: (
    sessionId: string,
    text: string,
    onFailure: (text: string) => void,
  ) => void;
  /** Turns "Watch CI and fix" on or off for one pull request (`pr.watch`), shown at once and undone on a refusal. */
  readonly setWatching: (pr: PrBadge, watching: boolean) => void;
  /** Unlinks a pull request from its Session at the revision shown (`pr.unlink`); the Node stops showing and watching it. */
  readonly unlink: (pr: PrBadge) => void;
  /** Watches the pull requests of the listed Sessions while the returned stop has not run. */
  readonly watchRows: (ids: readonly string[]) => () => void;
  /** Writes under way or failed: `link:<sessionId>`, `unlink:<linkId>` and `watch:<linkId>`. */
  readonly writes: ReadonlyMap<string, ReviewWrite>;
};

const BookContext = createContext<ReviewBook | undefined>(undefined);

export const ReviewBookProvider = ({
  book,
  children,
}: {
  readonly book?: ReviewBook;
  readonly children: ReactNode;
}) => <BookContext value={book}>{children}</BookContext>;

/** The page's review book; absent outside a live page, where panes show the frame's data. */
export const useReviewBook = (): ReviewBook | undefined => use(BookContext);

/** Follows one Session while the caller shows it, and gives its state; undefined without a book or a Session. */
export const useSessionReview = (
  sessionId: string | undefined,
): { readonly book?: ReviewBook; readonly review?: SessionReview } => {
  const book = useReviewBook();
  const follow = book?.follow;
  useEffect(
    () =>
      follow === undefined || sessionId === undefined
        ? undefined
        : follow(sessionId),
    [follow, sessionId],
  );
  const review =
    sessionId === undefined ? undefined : book?.reviews.get(sessionId);
  return {
    ...(book === undefined ? {} : { book }),
    ...(review === undefined ? {} : { review }),
  };
};

/** Watches the pull requests of the rows a list shows, and gives them by Session id. */
export const useRowPullRequests = (
  ids: readonly string[],
): ReadonlyMap<string, readonly PrBadge[]> | undefined => {
  const book = useReviewBook();
  const watchRows = book?.watchRows;
  const key = ids.join("\n");
  useEffect(
    () =>
      watchRows === undefined || key === ""
        ? undefined
        : watchRows(key.split("\n")),
    [key, watchRows],
  );
  return book?.pullRequests;
};

export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];

export type MergeRequest = {
  readonly expectedHeadRevision?: string | undefined;
  readonly mergeMethod?: MergeMethod | undefined;
  readonly number: number;
  readonly repository: string;
};

export const mergeTargetKey = ({
  expectedHeadRevision,
  mergeMethod,
  number,
  repository,
}: MergeRequest): string =>
  `${repository}#${String(number)}:${expectedHeadRevision ?? ""}:${mergeMethod ?? ""}`;

export const pullRequestMerge = changeSlot<MergeRequest>(
  "This page is not connected to a Node, so it cannot merge a pull request.",
);
