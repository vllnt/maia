"use client";

import { cn } from "@vllnt/ui";
import { ArrowLeft, FileDiff, GitBranch } from "lucide-react";

import { type ChangesView, useDock } from "../dock";

import { PullRequestBadge } from "./badge";
import { useSessionReview } from "./book";

const CHIP =
  "inline-flex h-6 min-w-0 shrink items-center gap-x-1 rounded-[var(--radius-control)] px-1.5 font-mono text-[11px] text-[oklch(var(--shell-text-secondary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

type Changes = ChangesView & { readonly onOpen: () => void };

/** The worktree branch and its base. */
const BranchChip = ({ base, branch, onOpen }: Changes) => (
  <button
    aria-label={`Branch ${branch}${base === undefined ? "" : `, from ${base}`}`}
    className={cn(CHIP, "hidden [@container(min-width:720px)]:inline-flex")}
    onClick={onOpen}
    title={branch}
    type="button"
  >
    <GitBranch
      aria-hidden="true"
      className="h-3 w-3 shrink-0"
      strokeWidth={1.5}
    />
    <span className="max-w-[180px] truncate">{branch}</span>
    {base === undefined ? null : (
      <>
        <ArrowLeft
          aria-hidden="true"
          className="h-3 w-3 shrink-0"
          strokeWidth={1.5}
        />
        <span className="max-w-[120px] truncate">{base}</span>
      </>
    )}
  </button>
);

/** The changed-file count and line counts against the base. */
const ChangedChip = ({ deletions, files, insertions, onOpen }: Changes) => {
  const count = files.length;
  return (
    <button
      aria-label={`${String(count)} file${count === 1 ? "" : "s"} changed against the base, committed or not: open Changes`}
      className={CHIP}
      onClick={onOpen}
      title="Changed against the base, committed or not"
      type="button"
    >
      <FileDiff
        aria-hidden="true"
        className="h-3 w-3 shrink-0"
        strokeWidth={1.5}
      />
      <span className="tabular-nums">{count}</span>
      {count === 0 ? null : (
        <span className="tabular-nums">
          <span className="text-[oklch(var(--status-done))]">
            +{insertions}
          </span>{" "}
          <span className="text-[oklch(var(--status-failed))]">
            −{deletions}
          </span>
        </span>
      )}
    </button>
  );
};

/**
 * The Session header's git chips: its worktree branch and base, the count of
 * files it changed against the base (committed or not), and its pull
 * request. The branch shows in a header 720 px wide or more, the rest from
 * 480 px; each chip opens its pane. Nothing shows for a Session without a
 * worktree or before the first read.
 */
export const SessionGitChips = ({
  sessionId,
}: {
  readonly sessionId: string;
}) => {
  const { review } = useSessionReview(sessionId);
  const dock = useDock();
  const changes =
    review?.changes.status === "ready" ? review.changes.value : undefined;
  const prs =
    review?.pullRequests.status === "ready"
      ? review.pullRequests.value
      : undefined;
  if (changes === undefined) return null;
  const onOpen = () => {
    dock.open("changes");
  };
  return (
    <span className="hidden min-w-0 items-center gap-x-0.5 [@container(min-width:480px)]:inline-flex">
      <BranchChip {...changes} onOpen={onOpen} />
      <ChangedChip {...changes} onOpen={onOpen} />
      {prs === undefined || prs.length === 0 ? null : (
        <button
          className={cn(CHIP, "px-0.5")}
          onClick={() => {
            dock.open("pullRequest");
          }}
          type="button"
        >
          <PullRequestBadge prs={prs} />
          <span className="sr-only">: open the Pull request pane</span>
        </button>
      )}
    </span>
  );
};
