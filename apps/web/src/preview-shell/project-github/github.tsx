"use client";

import { useState } from "react";

import type { CodeHostAccess } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";
import { RefreshCw } from "lucide-react";

import {
  FOCUS_RING,
  HomeSection,
  META_TEXT,
  MUTED,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
} from "../dock";
import { SkeletonRows } from "../onboarding";
import { ActionButton, MEDIUM, Notice } from "../settings";

import { AccessRefused } from "./access";
import { GithubFilters } from "./filters";
import {
  agoText,
  DEFAULT_QUERY,
  type Failed,
  type GithubAccessAnswer,
  type GithubListRead,
  type GithubQuery,
  refreshErrorText,
} from "./model";
import { GithubRow } from "./rows";
import { useGithubReader } from "./slot";

type Connected = Extract<CodeHostAccess, { readonly state: "connected" }>;

/** A read that failed, in the page's words, and the control that reads it again now. */
const Failure = ({ retry, text }: Pick<Failed, "retry" | "text">) => (
  <div className={cn(PAD_X, "space-y-2 py-3")}>
    <Notice live>{text}</Notice>
    {retry === undefined ? null : (
      <ActionButton onClick={retry}>Try again</ActionButton>
    )}
  </div>
);

/** The repository the Node reads and as whom, how old the list is, and the control that reads GitHub again now. */
const Status = ({
  access,
  fresh,
  now,
  onRefresh,
}: {
  readonly access: Connected;
  readonly fresh: GithubAccessAnswer;
  readonly now?: number;
  /** Absent while the list loads: there is nothing yet to read again. */
  readonly onRefresh?: () => void;
}) => {
  const ago = now === undefined ? undefined : agoText(fresh.observedAt, now);
  return (
    <div className={cn(PAD_X, "pt-2")}>
      <div className="flex min-h-7 items-center gap-x-2">
        <p className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span className={cn(ROW_TEXT, PRIMARY, MEDIUM, "truncate")}>
            {access.repository}
          </span>
          <span className={META_TEXT}>
            {access.viewer} · {access.permission}
          </span>
        </p>
        {ago === undefined ? null : (
          <span className={cn(META_TEXT, MUTED, "shrink-0 tabular-nums")}>
            {`Updated ${ago}`}
          </span>
        )}
        <button
          aria-label="Refresh"
          className={cn(
            FOCUS_RING,
            META_TEXT,
            "inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] hover:bg-[oklch(var(--shell-row-hover))] max-md:size-9",
          )}
          disabled={onRefresh === undefined}
          onClick={onRefresh}
          type="button"
        >
          <RefreshCw
            aria-hidden="true"
            className={cn("size-3.5", fresh.refreshing && "animate-spin")}
            strokeWidth={1.5}
          />
        </button>
      </div>
      <p aria-live="polite" className={cn(META_TEXT, MUTED)} role="status">
        {[
          fresh.refreshing ? "Refreshing…" : undefined,
          fresh.refreshError === undefined
            ? undefined
            : refreshErrorText(fresh.refreshError),
        ]
          .filter((line) => line !== undefined)
          .join(" ")}
      </p>
    </div>
  );
};

const WORDS = {
  issues: "issues",
  "pull-requests": "pull requests",
} as const;

/** The list itself, its "Load more", or what stands in for it while it loads or fails. */
const Body = ({
  now,
  query,
  read,
  sessionHref,
}: {
  readonly now?: number;
  readonly query: GithubQuery;
  readonly read: GithubListRead;
  readonly sessionHref: (sessionId: string) => string | undefined;
}) => {
  if (read.status === "loading") return <SkeletonRows />;
  if (read.status === "failed")
    return <Failure retry={read.retry} text={read.text} />;
  const { list, loadMore, more } = read;
  const title = query.kind === "issues" ? "Issues" : "Pull requests";
  return (
    <HomeSection
      count={
        list.nextCursor === undefined
          ? list.items.length
          : `${String(list.items.length)}+`
      }
      title={title}
    >
      {list.items.length === 0 ? (
        <p className={cn(META_TEXT, PAD_X, "py-2")}>
          {`No ${query.state} ${WORDS[query.kind]}`}
        </p>
      ) : (
        <ul aria-label={title}>
          {list.items.map((item) => (
            <GithubRow
              item={item}
              key={item.number}
              now={now}
              sessionHref={sessionHref}
            />
          ))}
        </ul>
      )}
      {list.nextCursor === undefined ? null : (
        <div className={cn(PAD_X, "space-y-1 py-2")}>
          <ActionButton disabled={more.status === "loading"} onClick={loadMore}>
            Load more
          </ActionButton>
          {more.status === "failed" ? (
            <p className={META_TEXT} role="status">
              {more.text}
            </p>
          ) : null}
        </div>
      )}
    </HomeSection>
  );
};

/**
 * The repository is readable: its status, the filters and the list. A list
 * answer that refuses wins over the access that said readable, since the
 * Node drops its lists the moment the access goes.
 */
const ReadableRepository = ({
  access,
  answer,
  onQuery,
  query,
  sessionHref,
  workspaceId,
}: {
  readonly access: Connected;
  readonly answer: GithubAccessAnswer;
  readonly onQuery: (query: GithubQuery) => void;
  readonly query: GithubQuery;
  readonly sessionHref: (sessionId: string) => string | undefined;
  readonly workspaceId: string;
}) => {
  const { useList, useNow } = useGithubReader();
  const read = useList(workspaceId, query);
  const now = useNow();
  if (read.status === "ready") {
    const { list, refresh: checkAgain } = read;
    if (list.access.state !== "connected")
      return <AccessRefused access={list.access} onCheckAgain={checkAgain} />;
  }
  const refresh = read.status === "ready" ? read.refresh : undefined;
  return (
    <>
      <Status
        access={access}
        fresh={read.status === "ready" ? read.list : answer}
        now={now}
        onRefresh={refresh}
      />
      <GithubFilters onChange={onQuery} query={query} />
      <Body now={now} query={query} read={read} sessionHref={sessionHref} />
    </>
  );
};

type SessionLinks = {
  /** Where a Session opens inside the app; none for a Session the page cannot link. */
  readonly sessionHref: (sessionId: string) => string | undefined;
};

/**
 * The tab for one Workspace: what the Node may read of its repository, then
 * its pull requests or issues, open pull requests first. When the Node cannot
 * read the repository, the reason and the fix stand in place of the lists.
 */
const WorkspaceGithub = ({
  sessionHref,
  workspaceId,
}: SessionLinks & { readonly workspaceId: string }) => {
  const access = useGithubReader().useAccess(workspaceId);
  const [query, setQuery] = useState<GithubQuery>(DEFAULT_QUERY);
  if (access.status === "loading") return <SkeletonRows />;
  if (access.status === "failed")
    return <Failure retry={access.retry} text={access.text} />;
  const { answer, refresh } = access;
  if (answer.access.state !== "connected")
    return <AccessRefused access={answer.access} onCheckAgain={refresh} />;
  return (
    <ReadableRepository
      access={answer.access}
      answer={answer}
      onQuery={setQuery}
      query={query}
      sessionHref={sessionHref}
      workspaceId={workspaceId}
    />
  );
};

export type ProjectGithubProps = SessionLinks & {
  /** The Project whose repository the tab reads, through its own checkout. */
  readonly projectId: string;
};

/**
 * A Project's GitHub tab. The Node reads a repository through a Workspace,
 * so the tab first finds the Project's own checkout, then reads that.
 */
export const ProjectGithub = ({
  projectId,
  sessionHref,
}: ProjectGithubProps) => {
  const workspace = useGithubReader().useWorkspace(projectId);
  if (workspace.status === "loading") return <SkeletonRows />;
  if (workspace.status === "failed")
    return <Failure retry={workspace.retry} text={workspace.text} />;
  if (workspace.workspaceId === undefined)
    return (
      <p className={cn(META_TEXT, PAD_X, "py-3")}>
        The Project has no ready Workspace, so there is no checkout to read the
        repository of.
      </p>
    );
  return (
    <WorkspaceGithub
      key={workspace.workspaceId}
      sessionHref={sessionHref}
      workspaceId={workspace.workspaceId}
    />
  );
};
