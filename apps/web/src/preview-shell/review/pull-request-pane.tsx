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
import { type PrBadge, pullRequestRefOf } from "./pull-request";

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

const watchLineOf = (pr: PrBadge) => {
  if (pr.watching)
    return "The Node wakes this Session when checks fail or an allowed reviewer comments, so the agent fixes them.";
  return pr.observation?.state === "open"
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
          disabled={pr.observation?.state !== "open" && !pr.watching}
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

/** The pull request's state and merge state, or that the Node has not read it yet. */
const StateLine = ({ pr }: { readonly pr: PrBadge }) => {
  const observation = pr.observation;
  if (observation === undefined)
    return <span>Not read yet: the Node polls the code host.</span>;
  const state = STATE[observation.state];
  const merge = MERGE[observation.mergeable];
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
      {observation.state === "open" ? (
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
      className={cn(FOCUS_RING, BUTTON_LINK, "mt-3")}
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      Open pull request
      <ExternalLink aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
    </a>
  );
};

/** One linked pull request: its state, merge state, check counts, the watch switch and a link out. */
const PullRequestCard = ({
  book,
  pr,
}: {
  readonly book: ReviewBook;
  readonly pr: PrBadge;
}) => (
  <article
    aria-label={`Pull request #${String(pr.number)}`}
    className={cn(PAD_X, DIVIDER, "border-b py-3")}
  >
    <h2
      className={cn(
        PRIMARY,
        "flex min-w-0 items-center gap-x-2 text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)]",
      )}
    >
      <span className="truncate font-mono">{pr.repository}</span>
      <span className={MUTED}>#{pr.number}</span>
    </h2>
    <div
      className={cn(
        META_TEXT,
        "mt-2 flex flex-wrap items-center gap-x-3 gap-y-1",
      )}
    >
      <StateLine pr={pr} />
    </div>
    {pr.pollError === undefined ? null : (
      <p className={cn(META_TEXT, ERROR, "mt-1.5")}>{pr.pollError}</p>
    )}
    <CheckCounts pr={pr} />
    <WatchToggle book={book} pr={pr} />
    <OpenPullRequest url={pr.url} />
    <p className={cn(META_TEXT, "mt-1.5")}>
      Merging from Maia isn&apos;t available yet.
    </p>
  </article>
);

const hintOf = (text: string, valid: boolean) =>
  text.trim() !== "" && !valid
    ? "That is not a pull request: use owner/name#12 or its address."
    : "The Node reads its state and checks; watching stays off until you turn it on.";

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

/** "Link existing pull request" (`pr.link`): its address or `owner/name#12`, through one of the Node's code-host connections. */
const LinkForm = ({
  book,
  connections,
  sessionId,
}: {
  readonly book: ReviewBook;
  readonly connections: readonly CodeHostConnection[];
  readonly sessionId: string;
}) => {
  const id = useId();
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string>();
  const write = book.writes.get(`link:${sessionId}`);
  const connectionId = picked ?? connections[0]?.id ?? "";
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
        value={connectionId}
      />
      <p className={cn(META_TEXT, "mt-1.5")} id={`${id}-hint`}>
        {hintOf(text, ref !== undefined)}
      </p>
      <Failure {...(write?.status === "failed" ? { text: write.text } : {})} />
    </form>
  );
};

/** The link form, or why the Node cannot link a pull request from this browser. */
const LinkSection = ({
  book,
  sessionId,
}: {
  readonly book: ReviewBook;
  readonly sessionId: string;
}) => {
  if (book.connections === undefined)
    return (
      <Note>
        This Node does not list its code-host connections to this browser, so a
        pull request cannot be linked here.
      </Note>
    );
  if (book.connections.length === 0)
    return (
      <Note>
        This Node has no code-host connection yet, so it cannot read a pull
        request.
      </Note>
    );
  return (
    <LinkForm
      book={book}
      connections={book.connections}
      sessionId={sessionId}
    />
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
        <LinkSection book={book} sessionId={sessionId} />
      ) : null}
    </>
  );
};

/** The Pull request pane on the Node: the Session's linked pull requests, the watch switch, and a way to link one. */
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
