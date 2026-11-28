import { cn } from "@vllnt/ui";
import {
  ArrowLeft,
  CircleCheck,
  CircleDashed,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  MessageSquare,
  TriangleAlert,
} from "lucide-react";
import type { ReactNode } from "react";

import { StatusGlyph } from "./status";
import {
  CAPS,
  DIVIDER,
  FOCUS_RING,
  META_TEXT,
  MUTED,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
} from "./styles";
import {
  checkLineOf,
  checkSummaryOf,
  mergeBlockerOf,
  webLinkOf,
} from "./summary";

import type { PullRequestView, ReviewRow } from "..";

const MERGE_REASON_ID = "dock-merge-reason";

/** Each pull request state's glyph, word and colour. */
export const STATE = {
  closed: {
    glyph: GitPullRequestClosed,
    label: "Closed",
    tone: "text-[oklch(var(--status-failed))]",
  },
  draft: {
    glyph: GitPullRequestDraft,
    label: "Draft",
    tone: "text-[oklch(var(--shell-text-secondary))]",
  },
  merged: {
    glyph: GitMerge,
    label: "Merged",
    tone: "text-[oklch(var(--status-unread))]",
  },
  open: {
    glyph: GitPullRequest,
    label: "Open",
    tone: "text-[oklch(var(--status-done))]",
  },
} as const;

/** Each merge state's glyph, words and colour. */
export const MERGE = {
  conflicting: {
    glyph: TriangleAlert,
    label: "Conflicts with the base branch",
    tone: "text-[oklch(var(--status-failed))]",
  },
  mergeable: {
    glyph: CircleCheck,
    label: "No conflicts with the base branch",
    tone: "text-[oklch(var(--status-done))]",
  },
  unknown: {
    glyph: CircleDashed,
    label: "Mergeability not known yet",
    tone: "text-[oklch(var(--shell-text-secondary))]",
  },
} as const;

const REVIEW: Readonly<
  Record<ReviewRow["state"], { readonly label: string; readonly tone: string }>
> = {
  approved: { label: "Approved", tone: "text-[oklch(var(--status-done))]" },
  "changes-requested": {
    label: "Changes requested",
    tone: "text-[oklch(var(--status-failed))]",
  },
  commented: {
    label: "Commented",
    tone: "text-[oklch(var(--shell-text-secondary))]",
  },
  waiting: {
    label: "Review requested",
    tone: "text-[oklch(var(--status-needs-you))]",
  },
};

const Section = ({
  children,
  count,
  title,
}: {
  readonly children: ReactNode;
  readonly count?: string;
  readonly title: string;
}) => (
  <section aria-label={title} className="pt-[var(--shell-thread-group-gap)]">
    <h3 className={cn(CAPS, PAD_X, "flex h-[30px] items-center gap-x-2")}>
      {title}
      {count === undefined ? null : (
        <span className={cn(MUTED, "normal-case tracking-normal")}>
          {count}
        </span>
      )}
    </h3>
    <ul className={PAD_X}>{children}</ul>
  </section>
);

/** The link out to the code host, when the Node gave a web address (`webLinkOf`); none otherwise. */
const OpenPullRequest = ({ url }: { readonly url: string }) => {
  const href = webLinkOf(url);
  return href === undefined ? null : (
    <a
      className={cn(
        FOCUS_RING,
        "inline-flex h-7 items-center gap-x-1.5 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))]",
      )}
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      Open pull request
      <ExternalLink aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
    </a>
  );
};

/**
 * Merge beside the link out, with the reason for its off state. A merge would be a
 * consequential step: a preview bound to this pull request and its head
 * commit, a confirmation, then a receipt.
 */
const MergeRow = ({ view }: { readonly view: PullRequestView }) => (
  <>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <button
        aria-describedby={MERGE_REASON_ID}
        className="inline-flex h-7 cursor-not-allowed items-center gap-x-1.5 rounded-[var(--radius-control)] bg-[oklch(var(--shell-bubble-bg))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-muted))]"
        disabled
        type="button"
      >
        <GitMerge aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
        Merge
      </button>
      <OpenPullRequest url={view.url} />
    </div>
    <p className={cn(META_TEXT, "mt-1.5")} id={MERGE_REASON_ID}>
      {mergeBlockerOf(view)}
    </p>
  </>
);

/** The pull request's title, state, branches, merge state and link. */
const Summary = ({ view }: { readonly view: PullRequestView }) => {
  const state = STATE[view.state];
  const merge = MERGE[view.mergeable];
  const StateGlyph = state.glyph;
  const MergeGlyph = merge.glyph;
  return (
    <header className={cn(PAD_X, DIVIDER, "border-b pb-3 pt-3")}>
      <h2
        className={cn(
          PRIMARY,
          "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] leading-[var(--shell-lh-body)]",
        )}
      >
        {view.title} <span className={MUTED}>#{view.number}</span>
      </h2>
      <div
        className={cn(
          META_TEXT,
          "mt-2 flex flex-wrap items-center gap-x-3 gap-y-1",
        )}
      >
        <span
          className={cn(
            "inline-flex items-center gap-x-1 font-[var(--shell-fw-medium)]",
            state.tone,
          )}
        >
          <StateGlyph
            aria-hidden="true"
            className="h-3.5 w-3.5"
            strokeWidth={1.75}
          />
          {state.label}
        </span>
        <span className="inline-flex min-w-0 items-center gap-x-1 font-mono">
          <span className="truncate">{view.base}</span>
          <ArrowLeft
            aria-label="from"
            className="h-3 w-3 shrink-0"
            strokeWidth={1.5}
          />
          <span className="truncate">{view.branch}</span>
        </span>
        <span className="font-mono">{view.repository}</span>
      </div>
      <p
        className={cn(
          META_TEXT,
          "mt-2 flex items-center gap-x-1.5",
          merge.tone,
        )}
      >
        <MergeGlyph
          aria-hidden="true"
          className="h-3.5 w-3.5"
          strokeWidth={1.75}
        />
        {merge.label}
      </p>
      <MergeRow view={view} />
    </header>
  );
};

const RowList = ({ view }: { readonly view: PullRequestView }) => (
  <>
    <Section count={checkLineOf(checkSummaryOf(view.checks))} title="Checks">
      {view.checks.map((check) => (
        <li
          className={cn(ROW_TEXT, "flex h-[28px] items-center gap-x-2 px-2.5")}
          key={check.id}
        >
          <StatusGlyph status={check.status} />
          <span className={cn(PRIMARY, "min-w-0 flex-1 truncate")}>
            {check.name}
          </span>
          <span className={cn(META_TEXT, "tabular-nums")}>
            {check.duration ?? ""}
          </span>
        </li>
      ))}
    </Section>
    <Section count={String(view.reviews.length)} title="Reviews">
      {view.reviews.map((review) => (
        <li
          className={cn(ROW_TEXT, "flex h-[28px] items-center gap-x-2 px-2.5")}
          key={review.id}
        >
          <MessageSquare
            aria-hidden="true"
            className={cn("h-3.5 w-3.5 shrink-0", REVIEW[review.state].tone)}
            strokeWidth={1.5}
          />
          <span className={cn(PRIMARY, "min-w-0 flex-1 truncate")}>
            {review.author}
          </span>
          <span
            className={cn(
              "text-[length:var(--shell-fs-meta)]",
              REVIEW[review.state].tone,
            )}
          >
            {REVIEW[review.state].label}
          </span>
        </li>
      ))}
    </Section>
  </>
);

/** One pull request of the Session: its state, the checks of its head, its reviews, and a link out. */
export const PullRequestPane = ({
  view,
}: {
  readonly view?: PullRequestView;
}) =>
  view === undefined ? (
    <p className={cn(META_TEXT, PAD_X, "py-3")}>
      This Session has no linked pull request.
    </p>
  ) : (
    <div className="h-full min-h-0 overflow-y-auto pb-3">
      <Summary view={view} />
      <RowList view={view} />
    </div>
  );
