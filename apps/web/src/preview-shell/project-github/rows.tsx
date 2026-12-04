import type { StatusTone } from "@maiaos/client-core/status-tone";
import type { CodeHostIssue, CodeHostPullRequest } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";
import { CircleCheck, CircleDot, MessageSquare, User } from "lucide-react";

import {
  FOCUS_RING,
  META_TEXT,
  MUTED,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
  webLinkOf,
} from "../dock";
import { PR_STATE_GLYPH, PR_STATE_TONE } from "../review";
import {
  countText,
  MEDIUM,
  relativeText,
  StatusChip,
  TextLink,
} from "../settings";

import type { GithubItem } from "./model";

const REVIEW: Readonly<
  Record<
    NonNullable<CodeHostPullRequest["review"]>,
    { readonly tone: StatusTone; readonly words: string }
  >
> = {
  approved: { tone: "ok", words: "Approved" },
  changes_requested: { tone: "broken", words: "Changes requested" },
  review_required: { tone: "needs-you", words: "Review required" },
};

const CHECKS: Readonly<
  Record<
    NonNullable<CodeHostPullRequest["checks"]>,
    { readonly tone: StatusTone; readonly words: string }
  >
> = {
  failing: { tone: "broken", words: "Checks failing" },
  passing: { tone: "ok", words: "Checks passing" },
  pending: { tone: "busy", words: "Checks pending" },
};

const isPullRequest = (item: GithubItem): item is CodeHostPullRequest =>
  "draft" in item;

/** The mark before the title: the pull request's state glyph, or the issue's dot or check. */
const StateMark = ({ item }: { readonly item: GithubItem }) => {
  const Glyph = isPullRequest(item)
    ? PR_STATE_GLYPH[item.state]
    : item.state === "open"
      ? CircleDot
      : CircleCheck;
  const tone = isPullRequest(item)
    ? PR_STATE_TONE[item.state]
    : PR_STATE_TONE[item.state === "open" ? "open" : "merged"];
  return (
    <Glyph
      aria-hidden="true"
      className={cn("mt-[3px] size-3.5 shrink-0", tone)}
      strokeWidth={1.75}
    />
  );
};

/** Whether a pull request merges cleanly: quiet when it does, a red chip when it does not. */
const MergeState = ({ conflicting }: { readonly conflicting: boolean }) =>
  conflicting ? (
    <StatusChip plain tone="broken">
      Conflicts
    </StatusChip>
  ) : (
    <span>Mergeable</span>
  );

/** What a pull request says of itself: draft, review, checks and whether it merges. A closed one says how it ended. */
const PullRequestFacts = ({ item }: { readonly item: CodeHostPullRequest }) => {
  const open = item.state === "open";
  const review =
    open && item.review !== undefined ? REVIEW[item.review] : undefined;
  const checks =
    open && item.checks !== undefined ? CHECKS[item.checks] : undefined;
  return (
    <>
      {item.draft ? (
        <StatusChip plain tone="off">
          Draft
        </StatusChip>
      ) : null}
      {open ? null : (
        <StatusChip plain tone="off">
          {item.state === "merged" ? "Merged" : "Closed"}
        </StatusChip>
      )}
      {review === undefined ? null : (
        <StatusChip plain tone={review.tone}>
          {review.words}
        </StatusChip>
      )}
      {checks === undefined ? null : (
        <StatusChip plain tone={checks.tone}>
          {checks.words}
        </StatusChip>
      )}
      {open && item.mergeable !== undefined ? (
        <MergeState conflicting={item.mergeable === "conflicting"} />
      ) : null}
    </>
  );
};

/** What an issue says of itself: its labels, its assignees and its number of comments. */
const IssueFacts = ({ item }: { readonly item: CodeHostIssue }) => (
  <>
    {item.state === "open" ? null : (
      <StatusChip plain tone="off">
        Closed
      </StatusChip>
    )}
    {item.labels.map((label) => (
      <span
        className="rounded-full border border-[oklch(var(--shell-divider))] px-1.5 text-[11px] leading-[16px]"
        key={label}
      >
        {label}
      </span>
    ))}
    {item.assignees.length === 0 ? null : (
      <span className="inline-flex items-center gap-x-1">
        <User aria-hidden="true" className="size-3" strokeWidth={1.5} />
        <span className="sr-only">Assigned to</span>
        {item.assignees.join(", ")}
      </span>
    )}
    {item.comments === 0 ? null : (
      <span className="inline-flex items-center gap-x-1">
        <MessageSquare
          aria-hidden="true"
          className="size-3"
          strokeWidth={1.5}
        />
        {countText(item.comments, "comment", "comments")}
      </span>
    )}
  </>
);

/** The number and the title; the title opens the item on GitHub in a new tab, and its link covers the row. */
const RowTitle = ({ item }: { readonly item: GithubItem }) => {
  const link = webLinkOf(item.url);
  return (
    <div className="flex min-w-0 items-baseline gap-x-2">
      <span className={cn(META_TEXT, MUTED, "shrink-0 tabular-nums")}>
        #{item.number}
      </span>
      {link === undefined ? (
        <span className={cn(ROW_TEXT, PRIMARY, MEDIUM, "min-w-0 truncate")}>
          {item.title}
        </span>
      ) : (
        <a
          className={cn(
            FOCUS_RING,
            ROW_TEXT,
            PRIMARY,
            MEDIUM,
            "min-w-0 truncate after:absolute after:inset-0",
          )}
          href={link}
          rel="noopener noreferrer"
          target="_blank"
        >
          {item.title}
          <span className="sr-only"> (opens on GitHub)</span>
        </a>
      )}
    </div>
  );
};

/**
 * One pull request or issue: its number and title, then what it says of
 * itself and how long ago it changed. A Session link sits above the title's.
 */
export const GithubRow = ({
  item,
  now,
  sessionHref,
}: {
  readonly item: GithubItem;
  /** The clock in milliseconds; absent before its first reading, and the age with it. */
  readonly now?: number;
  readonly sessionHref: (sessionId: string) => string | undefined;
}) => {
  const age = now === undefined ? undefined : relativeText(item.updatedAt, now);
  const session =
    isPullRequest(item) && item.sessionId !== undefined
      ? sessionHref(item.sessionId)
      : undefined;
  return (
    <li
      className={cn(
        PAD_X,
        "relative grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 py-2 hover:bg-[oklch(var(--shell-row-hover))]",
      )}
    >
      <StateMark item={item} />
      <RowTitle item={item} />
      <div
        className={cn(
          META_TEXT,
          "col-start-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5",
        )}
      >
        {item.author === undefined ? null : <span>{item.author}</span>}
        {isPullRequest(item) ? (
          <PullRequestFacts item={item} />
        ) : (
          <IssueFacts item={item} />
        )}
        {age === undefined ? null : <span className={MUTED}>{age}</span>}
        {session === undefined ? null : (
          <TextLink
            className={cn(
              FOCUS_RING,
              "relative z-10 rounded-[var(--radius-control)] underline-offset-2 hover:underline",
            )}
            href={session}
          >
            <span aria-hidden="true">Session</span>
            <span className="sr-only">{`Session of #${String(item.number)}`}</span>
          </TextLink>
        )}
      </div>
    </li>
  );
};
