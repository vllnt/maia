"use client";

import { useId, useState } from "react";

import { Button, cn, Input, Switch } from "@vllnt/ui";
import { ExternalLink } from "lucide-react";

import {
  CAPS,
  DIVIDER,
  FOCUS_RING,
  MERGE,
  META_TEXT,
  MUTED,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
  STATE,
  StatusGlyph,
  webLinkOf,
} from "../dock";

import {
  type CodeHostConnection,
  type ReviewBook,
  type ReviewRead,
  useSessionReview,
} from "./book";
import { PaneLoading } from "./changes-pane";
import {
  checksToneOf,
  type PrBadge,
  pullRequestRefOf,
  stateOf,
} from "./pull-request";

/** The Node links five pull requests to one Session at most (`MAX_PR_LINKS_PER_SESSION`). */
const MAX_LINKS = 5;

const ERROR = "text-[oklch(var(--status-failed))]";

const BUTTON_LINK =
  "inline-flex h-7 items-center gap-x-1.5 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))]";

const Note = ({ children }: { readonly children: string }) => (
  <p className={cn(META_TEXT, PAD_X, "py-3")}>{children}</p>
);

const Failure = ({ text }: { readonly text?: string }) =>
  text === undefined ? null : (
    <p className={cn(META_TEXT, ERROR, "mt-1")} role="alert">
      {text}
    </p>
  );

/** Checks by status, as `pr.status` counts them; their names wait on a read that lists them. */
const CheckCounts = ({ pr }: { readonly pr: PrBadge }) => {
  const checks = pr.observation?.checks;
  if (checks === undefined) return null;
  const rows = [
    { count: checks.failed, label: "failing", status: "failed" },
    { count: checks.pending, label: "pending", status: "pending" },
    { count: checks.passed, label: "passed", status: "passed" },
  ] as const;
  const total = checks.failed + checks.pending + checks.passed;
  return (
    <section aria-label="Checks" className="pt-3">
      <h3 className={cn(CAPS, "flex h-[26px] items-center gap-x-2")}>
        <span>Checks</span>
        <span className={cn(MUTED, "normal-case tracking-normal")}>
          {total === 0 ? "none" : String(total)}
        </span>
      </h3>
      <ul>
        {rows
          .filter(({ count }) => count > 0)
          .map(({ count, label, status }) => (
            <li
              className={cn(ROW_TEXT, "flex h-[26px] items-center gap-x-2")}
              key={status}
            >
              <StatusGlyph status={status} />
              <span className={cn(PRIMARY, "tabular-nums")}>{count}</span>
              <span className={META_TEXT}>{label}</span>
            </li>
          ))}
      </ul>
      <p className={cn(META_TEXT, "mt-1")}>
        Check names aren&apos;t shown in the browser yet.
      </p>
    </section>
  );
};

const CHECKS_WORDS = {
  failing: "Checks failing",
  passing: "Checks passing",
  pending: "Checks pending",
} as const;

const REVIEW_WORDS = {
  approved: "Approved",
  ["changes_requested"]: "Changes requested",
  ["review_required"]: "Review required",
} as const;

/** The code host's read of the checks and review, beside the watch's counts: checks show here until the Node polls them. */
const HostReadLine = ({ pr }: { readonly pr: PrBadge }) => {
  const summary = pr.summary;
  if (summary === undefined) return null;
  const tone = checksToneOf(pr);
  const checks =
    pr.observation !== undefined || summary.checks === undefined ? undefined : (
      <span className="inline-flex items-center gap-x-1">
        {tone === undefined ? null : <StatusGlyph status={tone} />}
        {CHECKS_WORDS[summary.checks]}
      </span>
    );
  return (
    <div
      className={cn(
        META_TEXT,
        "mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1",
      )}
    >
      {checks}
      {summary.review === undefined ? null : (
        <span>{REVIEW_WORDS[summary.review]}</span>
      )}
    </div>
  );
};

const watchLineOf = (pr: PrBadge) => {
  if (pr.watching)
    return "The Node wakes this Session when checks fail or an allowed reviewer comments, so the agent fixes them.";
  return stateOf(pr) === "open"
    ? "Off: the Session hears nothing until you send a message."
    : "The Node watches open pull requests alone.";
};

/** The "Watch CI and fix" switch (`pr.watch`): on, the Node wakes the Session on failing checks and review comments. */
const WatchToggle = ({
  book,
  pr,
}: {
  readonly book: ReviewBook;
  readonly pr: PrBadge;
}) => {
  const id = useId();
  const write = book.writes.get(`watch:${pr.linkId}`);
  return (
    <div className="mt-3">
      <div className="flex items-center justify-between gap-x-3">
        <label
          className={cn(ROW_TEXT, PRIMARY, "font-[var(--shell-fw-medium)]")}
          htmlFor={id}
        >
          Watch CI and fix
        </label>
        <Switch
          aria-describedby={`${id}-line`}
          checked={pr.watching}
          disabled={stateOf(pr) !== "open" && !pr.watching}
          id={id}
          onCheckedChange={(watching) => {
            book.setWatching(pr, watching);
          }}
        />
      </div>
      <p className={cn(META_TEXT, "mt-1")} id={`${id}-line`}>
        {watchLineOf(pr)}
      </p>
      <Failure {...(write?.status === "failed" ? { text: write.text } : {})} />
    </div>
  );
};

/** The state and merge state to show: the watch's last poll, else the code host's read; absent before either. */
const shownStateOf = (pr: PrBadge) => {
  if (pr.observation !== undefined) return pr.observation;
  const summary = pr.summary;
  if (summary === undefined) return;
  return {
    mergeable: summary.mergeable ?? "unknown",
    state: summary.draft && summary.state === "open" ? "draft" : summary.state,
  } as const;
};

/** The pull request's state and merge state, or that the Node has not read it yet. */
const StateLine = ({ pr }: { readonly pr: PrBadge }) => {
  const shown = shownStateOf(pr);
  if (shown === undefined)
    return pr.summaryError === undefined ? (
      <span>Not read yet: the Node polls the code host.</span>
    ) : null;
  const state = STATE[shown.state];
  const merge = MERGE[shown.mergeable];
  const StateGlyph = state.glyph;
  const MergeGlyph = merge.glyph;
  return (
    <>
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
      {shown.state === "open" || shown.state === "draft" ? (
        <span className={cn("inline-flex items-center gap-x-1", merge.tone)}>
          <MergeGlyph
            aria-hidden="true"
            className="h-3.5 w-3.5"
            strokeWidth={1.75}
          />
          {merge.label}
        </span>
      ) : null}
    </>
  );
};

/** The link out to the code host, when the Node gave a web address (`webLinkOf`); none otherwise. */
const OpenPullRequest = ({ url }: { readonly url: string }) => {
  const href = webLinkOf(url);
  return href === undefined ? null : (
    <a
      className={cn(FOCUS_RING, BUTTON_LINK)}
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      Open pull request
      <ExternalLink aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
    </a>
  );
};

/** "Unlink" (`pr.unlink`): the Node stops showing and watching the pull request; the pull request itself stays. */
const UnlinkButton = ({
  book,
  pr,
}: {
  readonly book: ReviewBook;
  readonly pr: PrBadge;
}) => {
  const sending = book.writes.get(`unlink:${pr.linkId}`)?.status === "sending";
  return (
    <button
      aria-label={`Unlink pull request #${String(pr.number)}`}
      className={cn(FOCUS_RING, BUTTON_LINK, "disabled:opacity-50")}
      disabled={sending}
      onClick={() => {
        book.unlink(pr);
      }}
      type="button"
    >
      {sending ? "Unlinking…" : "Unlink"}
    </button>
  );
};

const CardError = ({ text }: { readonly text?: string }) =>
  text === undefined ? null : (
    <p className={cn(META_TEXT, ERROR, "mt-1.5")}>{text}</p>
  );

/** The card's heading: the repository and number, and the title the code host gave. */
const CardHeading = ({ pr }: { readonly pr: PrBadge }) => (
  <>
    <h2
      className={cn(
        PRIMARY,
        "flex min-w-0 items-center gap-x-2 text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)]",
      )}
    >
      <span className="truncate font-mono">{pr.repository}</span>
      <span className={MUTED}>#{pr.number}</span>
    </h2>
    {pr.summary === undefined ? null : (
      <p className={cn(ROW_TEXT, PRIMARY, "mt-1 break-words")}>
        {pr.summary.title}
      </p>
    )}
  </>
);

/** One linked pull request: its title, state, merge state, checks and review, the watch switch, a link out and Unlink. */
const PullRequestCard = ({
  book,
  pr,
}: {
  readonly book: ReviewBook;
  readonly pr: PrBadge;
}) => {
  const unlinked = book.writes.get(`unlink:${pr.linkId}`);
  return (
    <article
      aria-label={`Pull request #${String(pr.number)}`}
      className={cn(PAD_X, DIVIDER, "border-b py-3")}
    >
      <CardHeading pr={pr} />
      <div
        className={cn(
          META_TEXT,
          "mt-2 flex flex-wrap items-center gap-x-3 gap-y-1",
        )}
      >
        <StateLine pr={pr} />
      </div>
      <HostReadLine pr={pr} />
      <CardError
        {...(pr.summaryError === undefined ? {} : { text: pr.summaryError })}
      />
      <CardError
        {...(pr.pollError === undefined ? {} : { text: pr.pollError })}
      />
      <CheckCounts pr={pr} />
      <WatchToggle book={book} pr={pr} />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <OpenPullRequest url={pr.url} />
        <UnlinkButton book={book} pr={pr} />
      </div>
      <Failure
        {...(unlinked?.status === "failed" ? { text: unlinked.text } : {})}
      />
      <p className={cn(META_TEXT, "mt-1.5")}>
        Merging from Maia isn&apos;t available yet.
      </p>
    </article>
  );
};

const hintOf = (text: string, valid: boolean, throughHost: boolean) => {
  if (text.trim() !== "" && !valid)
    return "That is not a pull request: use owner/name#12 or its address.";
  return throughHost
    ? "The Node reads its state and checks through this computer's gh; watching stays off until you turn it on."
    : "The Node reads its state and checks; watching stays off until you turn it on.";
};

/** The connection a link goes through, when the Node has more than one. */
const ConnectionPicker = ({
  connections,
  onPick,
  value,
}: {
  readonly connections: readonly CodeHostConnection[];
  readonly onPick: (id: string) => void;
  readonly value: string;
}) =>
  connections.length < 2 ? null : (
    <select
      aria-label="Code-host connection"
      className={cn(
        FOCUS_RING,
        META_TEXT,
        "mt-2 h-8 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] bg-transparent px-2",
      )}
      onChange={(event) => {
        onPick(event.target.value);
      }}
      value={value}
    >
      {connections.map((connection) => (
        <option key={connection.id} value={connection.id}>
          {connection.name}
        </option>
      ))}
    </select>
  );

/**
 * "Link existing pull request" (`pr.link`): its address or `owner/name#12`,
 * through one of the Node's code-host connections, or through the host's
 * signed-in `gh` when the Node lists none to this browser.
 */
const LinkForm = ({
  book,
  sessionId,
}: {
  readonly book: ReviewBook;
  readonly sessionId: string;
}) => {
  const id = useId();
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string>();
  const write = book.writes.get(`link:${sessionId}`);
  const connections = book.connections ?? [];
  const connectionId = picked ?? connections[0]?.id;
  const ref = pullRequestRefOf(text);
  const sending = write?.status === "sending";
  return (
    <form
      aria-label="Link an existing pull request"
      className={cn(PAD_X, "py-3")}
      onSubmit={(event) => {
        event.preventDefault();
        if (ref === undefined || sending) return;
        book.link(sessionId, connectionId, ref);
        setText("");
      }}
    >
      <label className={cn(CAPS, "block")} htmlFor={id}>
        Link existing pull request
      </label>
      <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
        <Input
          aria-describedby={`${id}-hint`}
          className="min-w-0 flex-1 font-mono text-[length:var(--shell-fs-row)]"
          id={id}
          onChange={(event) => {
            setText(event.target.value);
          }}
          placeholder="owner/name#12 or the pull request's address"
          value={text}
        />
        <Button disabled={ref === undefined || sending} size="sm" type="submit">
          {sending ? "Linking…" : "Link"}
        </Button>
      </div>
      <ConnectionPicker
        connections={connections}
        onPick={setPicked}
        value={connectionId ?? ""}
      />
      <p className={cn(META_TEXT, "mt-1.5")} id={`${id}-hint`}>
        {hintOf(text, ref !== undefined, connectionId === undefined)}
      </p>
      <Failure {...(write?.status === "failed" ? { text: write.text } : {})} />
    </form>
  );
};

const Body = ({
  book,
  read,
  sessionId,
}: {
  readonly book: ReviewBook;
  readonly read?: ReviewRead<readonly PrBadge[]>;
  readonly sessionId: string;
}) => {
  if (read === undefined || read.status === "loading")
    return <PaneLoading label="Reading the pull request" />;
  if (read.status === "none")
    return (
      <Note>
        This Session has no worktree of its own, so it has no branch to open a
        pull request from.
      </Note>
    );
  if (read.status === "failed") return <Note>{read.text}</Note>;
  return (
    <>
      {read.value.length === 0 ? (
        <Note>
          No pull request links to this Session yet. Opening one from Maia
          isn&apos;t available yet.
        </Note>
      ) : (
        read.value.map((pr) => (
          <PullRequestCard book={book} key={pr.linkId} pr={pr} />
        ))
      )}
      {read.value.length < MAX_LINKS ? (
        <LinkForm book={book} sessionId={sessionId} />
      ) : null}
    </>
  );
};

/** The Pull request pane on the Node: the Session's linked pull requests, the watch switch, and a way to link and unlink one. */
export const LivePullRequestPane = ({
  sessionId,
}: {
  readonly sessionId?: string;
}) => {
  const { book, review } = useSessionReview(sessionId);
  if (sessionId === undefined)
    return <Note>Open a Session to see its pull request.</Note>;
  if (book === undefined)
    return <PaneLoading label="Reading the pull request" />;
  return (
    <div className="h-full min-h-0 overflow-y-auto pb-3">
      <Body
        book={book}
        {...(review === undefined ? {} : { read: review.pullRequests })}
        sessionId={sessionId}
      />
    </div>
  );
};

/** One linked pull request on a line: its repository, number and title, its state and a link out. */
const LinkedRow = ({ pr }: { readonly pr: PrBadge }) => (
  <li className={cn(PAD_X, DIVIDER, "border-b py-2.5")}>
    <CardHeading pr={pr} />
    <div
      className={cn(
        META_TEXT,
        "mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1",
      )}
    >
      <StateLine pr={pr} />
      <OpenPullRequest url={pr.url} />
    </div>
  </li>
);

/**
 * The Linked pull requests pane on the Node: one line for each pull request
 * linked to the Session, from the same `pr.status` read as the Pull request
 * pane, where a person watches, links and unlinks them.
 */
export const LiveLinkedPullRequestsPane = ({
  sessionId,
}: {
  readonly sessionId?: string;
}) => {
  const { review } = useSessionReview(sessionId);
  const read = review?.pullRequests;
  if (sessionId === undefined)
    return <Note>Open a Session to see its linked pull requests.</Note>;
  if (read === undefined || read.status === "loading")
    return <PaneLoading label="Reading the linked pull requests" />;
  if (read.status === "none")
    return (
      <Note>
        This Session has no worktree of its own, so no pull request links to it.
      </Note>
    );
  if (read.status === "failed") return <Note>{read.text}</Note>;
  if (read.value.length === 0)
    return <Note>No pull request links to this Session yet.</Note>;
  return (
    <ul
      aria-label="Linked pull requests"
      className="h-full min-h-0 overflow-y-auto"
    >
      {read.value.map((pr) => (
        <LinkedRow key={pr.linkId} pr={pr} />
      ))}
    </ul>
  );
};
