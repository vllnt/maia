"use client";

import { cn } from "@vllnt/ui";
import {
  CircleCheck,
  CircleDot,
  CircleX,
  Eye,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
} from "lucide-react";

import { useReviewBook } from "./book";
import {
  badgeLabelOf,
  checksLineOf,
  checksToneOf,
  leadOf,
  type PrBadge,
  stateOf,
} from "./pull-request";

/** The glyph and tone of a pull request state, as the badge draws them. */
export const STATE_GLYPH = {
  closed: GitPullRequestClosed,
  merged: GitMerge,
  open: GitPullRequest,
} as const;

export const STATE_TONE = {
  closed: "text-[oklch(var(--status-failed))]",
  merged: "text-[oklch(var(--status-unread))]",
  open: "text-[oklch(var(--status-done))]",
} as const;

const CHECK = {
  failed: { glyph: CircleX, tone: "text-[oklch(var(--status-failed))]" },
  passed: { glyph: CircleCheck, tone: "text-[oklch(var(--status-done))]" },
  pending: { glyph: CircleDot, tone: "text-[oklch(var(--status-needs-you))]" },
} as const;

/**
 * A pull request at a glance: its state glyph and number, the checks as
 * `passed/all` with their tone, and an eye while the Node watches it. The
 * words are its accessible name and tooltip.
 */
export const PullRequestBadge = ({
  className,
  prs,
}: {
  readonly className?: string;
  readonly prs: readonly PrBadge[];
}) => {
  const pr = leadOf(prs);
  if (pr === undefined) return null;
  const read = stateOf(pr);
  const state = read ?? "open";
  const StateGlyph = STATE_GLYPH[state];
  const tone = checksToneOf(pr);
  const checks = checksLineOf(pr);
  const CheckGlyph = tone === undefined ? undefined : CHECK[tone].glyph;
  const label = badgeLabelOf(pr);
  return (
    <span
      aria-label={label}
      className={cn(
        "inline-flex shrink-0 items-center gap-x-1 rounded-full border border-[oklch(var(--shell-divider))] px-1.5 font-mono text-[11px] leading-[16px] text-[oklch(var(--shell-text-secondary))]",
        className,
      )}
      role="img"
      title={label}
    >
      <StateGlyph
        aria-hidden="true"
        className={cn(
          "h-3 w-3",
          read === undefined
            ? "text-[oklch(var(--shell-text-muted))]"
            : STATE_TONE[state],
        )}
        strokeWidth={1.75}
      />
      <span className="tabular-nums">#{pr.number}</span>
      {CheckGlyph === undefined || tone === undefined ? null : (
        <CheckGlyph
          aria-hidden="true"
          className={cn("h-3 w-3", CHECK[tone].tone)}
          strokeWidth={1.75}
        />
      )}
      {checks === undefined ? null : (
        <span className="tabular-nums">{checks}</span>
      )}
      {pr.watching ? (
        <Eye aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
      ) : null}
      {prs.length > 1 ? (
        <span className="tabular-nums">+{prs.length - 1}</span>
      ) : null}
    </span>
  );
};

/** The badge of one Session from the page's review book; nothing without a book or a linked pull request. */
export const SessionPullRequestBadge = ({
  className,
  sessionId,
}: {
  readonly className?: string;
  readonly sessionId: string;
}) => {
  const prs = useReviewBook()?.pullRequests.get(sessionId);
  return prs === undefined || prs.length === 0 ? null : (
    <PullRequestBadge
      prs={prs}
      {...(className === undefined ? {} : { className })}
    />
  );
};
