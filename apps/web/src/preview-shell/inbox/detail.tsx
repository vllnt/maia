"use client";

import { cn } from "@vllnt/ui";

import { useArchiveSession } from "../attention";
import { usePreviewStore } from "../frame";
import { ShellLink as Link } from "../navigation";
import { CliOnly } from "../node-flow";
import { type Principal, PrincipalAvatar } from "../people";
import { RequestPeekCard } from "../requests";

import type { InboxItem } from "./model";
import { crumbsOf, targetOf } from "./where";

const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]";
const BUTTON = cn(
  "inline-flex h-7 shrink-0 items-center justify-center gap-x-1.5 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))] disabled:cursor-not-allowed disabled:opacity-50",
  FOCUS,
);
const PRIMARY = cn(
  BUTTON,
  "border-[oklch(var(--shell-text-primary))] bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-soft))]",
);

/**
 * Workspace › Project › Session (or goal). A row leaves the Workspace out
 * (the page is one Workspace's Inbox); the last part takes the free width.
 */
export const Crumbs = ({
  item,
  withWorkspace = true,
}: {
  readonly item: InboxItem;
  readonly withWorkspace?: boolean;
}) => {
  const { data } = usePreviewStore();
  const crumbs = crumbsOf(item.place, data).slice(withWorkspace ? 0 : 1);
  return (
    <span className={cn(META, "flex min-w-0 items-center gap-x-1")}>
      {crumbs.map((crumb, index) => (
        <span
          className={cn(
            "flex items-center gap-x-1",
            index === crumbs.length - 1 ? "min-w-0" : "max-w-[9rem] shrink-0",
          )}
          key={crumb.href}
        >
          {index === 0 ? null : <span aria-hidden="true">›</span>}
          <span className="truncate">{crumb.label}</span>
        </span>
      ))}
    </span>
  );
};

/** Settling an item in the Node's Inbox: the CLI's, until the browser may call it. */
const SETTLE_CLI =
  "maia inbox settle <inbox-id> --expected-revision <revision>";

/**
 * Archives the Session behind a failed item (`session.archive`, with Undo):
 * the Node's answer settles it, and a refusal puts the item back.
 */
const ArchiveFailed = ({ item }: { readonly item: InboxItem }) => {
  const archive = useArchiveSession();
  const sessionId = item.place.sessionId;
  if (archive === undefined || sessionId === undefined) return null;
  const handleArchive = () => {
    archive({ id: sessionId, title: item.actorId });
  };
  return (
    <button className={BUTTON} onClick={handleArchive} type="button">
      Archive Session
    </button>
  );
};

/**
 * What the person can do from the Inbox: answer the request the Session
 * waits on (`approval.respond`, through the request book), archive a failed
 * Session, or open it. Settling or snoozing the item itself needs
 * `inbox.settle` and `inbox.snooze`, which the browser cannot call yet.
 */
const Actions = ({ item }: { readonly item: InboxItem }) => (
  <div className="flex flex-col gap-y-3">
    {item.wait === undefined ? null : <RequestPeekCard wait={item.wait} />}
    <div className="flex flex-wrap gap-2">
      <Link
        className={cn(item.wait === undefined ? PRIMARY : BUTTON, "w-fit")}
        href={targetOf(item.place)}
      >
        Open the Session
      </Link>
      {item.kind === "failure" ? <ArchiveFailed item={item} /> : null}
    </div>
    <CliOnly
      command={SETTLE_CLI}
      missing="Marking an item done or snoozing it is not in the browser yet."
    />
  </div>
);

/** The open item at the right of the list (or full screen on a phone). */
export const InboxDetail = ({
  actor,
  item,
}: {
  readonly actor?: Principal;
  readonly item: InboxItem;
}) => (
  <article aria-label={item.summary} className="flex flex-col gap-y-4 p-5">
    <header className="flex items-start gap-x-3">
      {actor === undefined ? null : (
        <PrincipalAvatar
          presence={actor.kind === "person"}
          principal={actor}
          size="md"
        />
      )}
      <div className="flex min-w-0 flex-col gap-y-1">
        <p className="text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]">
          <span className="font-[var(--shell-fw-semibold)]">
            {actor?.name ?? item.actorId}
          </span>{" "}
          {item.summary}
        </p>
        <Crumbs item={item} />
      </div>
    </header>
    {item.detail === undefined ? null : (
      <blockquote className="border-l-2 border-[oklch(var(--shell-divider))] pl-3 text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-soft))]">
        {item.detail}
      </blockquote>
    )}
    {item.nodeWords === undefined ? null : (
      <details className={META}>
        <summary className="cursor-pointer select-none">
          What the Node said
        </summary>
        <span className="mt-0.5 block break-words">{item.nodeWords}</span>
      </details>
    )}
    {item.reason === undefined ? null : (
      <p className={META}>
        <span className="text-[oklch(var(--shell-text-primary))]">Why: </span>
        {item.reason}
      </p>
    )}
    {item.operation === undefined ? null : (
      <p className={META}>
        Wants to:{" "}
        <span className="text-[oklch(var(--shell-text-primary))]">
          {item.operation.summary}
        </span>
      </p>
    )}
    <Actions item={item} key={item.id} />
  </article>
);
