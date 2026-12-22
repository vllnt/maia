"use client";

import { cn } from "@vllnt/ui";

import { useArchiveSession, useInboxActions } from "../../attention";
import { usePreviewStore, useShellNow } from "../../frame";
import { ShellLink as Link } from "../../navigation";
import { type Principal, PrincipalAvatar } from "../../people";
import { RequestPeekCard } from "../../requests";
import { SecretAnswer } from "../../secrets";
import type { InboxItem } from "../model";
import { BotProposal } from "../model";
import { MustRead } from "../model";
import { snoozeUntilOf } from "../model";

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
          <span className="truncate" title={crumb.label}>
            {crumb.label}
          </span>
        </span>
      ))}
    </span>
  );
};

/**
 * Done or Snooze on an item, where the item names the Node's own (`node`),
 * or Archive on the Session the item names.
 */
export type Change = (
  item: InboxItem,
  change: "archive" | "done" | "snooze",
) => void;

/** Whether the person can archive the Session behind an item from the Inbox. */
export const useCanArchive = () => {
  const archive = useArchiveSession();
  return (item: InboxItem) =>
    archive !== undefined && item.place.sessionId !== undefined;
};

/**
 * Done and Snooze on the Node's item behind an Inbox item, and Archive on its
 * Session (`session.archive`), each with Undo: the item leaves at once, and a
 * refusal puts it back. An item without the Node's item or a Session keeps
 * its own answer.
 */
export const useChange = (): Change => {
  const actions = useInboxActions();
  const archive = useArchiveSession();
  const now = useShellNow();
  return (item, change) => {
    if (change === "archive") {
      const { sessionId } = item.place;
      if (archive !== undefined && sessionId !== undefined)
        archive({ id: sessionId, title: item.actorId });
      return;
    }
    if (actions === undefined || item.node === undefined) return;
    const held = { ...item.node, title: item.actorId };
    if (change === "done") actions.settle(held);
    else actions.snooze(held, snoozeUntilOf(now));
  };
};

/** Archive (E) on the Session behind an item, with Undo. */
const ArchiveSession = ({ item }: { readonly item: InboxItem }) => {
  const change = useChange();
  if (!useCanArchive()(item)) return null;
  return (
    <button
      aria-keyshortcuts="E"
      className={BUTTON}
      onClick={() => {
        change(item, "archive");
      }}
      title="Archive the Session (E)"
      type="button"
    >
      Archive Session
    </button>
  );
};

/** Done (D) and Snooze until tomorrow 9:00 (H) for an item the Node holds; none for a Session that waits on an answer. A person marks a text to read as read. */
const DoneAndSnooze = ({ item }: { readonly item: InboxItem }) => {
  const change = useChange();
  if (item.node === undefined) return null;
  return (
    <>
      <button
        aria-keyshortcuts="D"
        className={PRIMARY}
        onClick={() => {
          change(item, "done");
        }}
        title={item.kind === "read" ? "Mark read (D)" : "Mark done (D)"}
        type="button"
      >
        {item.kind === "read" ? "Mark read" : "Done"}
      </button>
      <button
        aria-keyshortcuts="H"
        className={BUTTON}
        onClick={() => {
          change(item, "snooze");
        }}
        title="Snooze until tomorrow 9:00 (H)"
        type="button"
      >
        Snooze
      </button>
    </>
  );
};

/**
 * What the person can do from the Inbox: answer the request the Session
 * waits on (`approval.respond`, through the request book), approve or deny
 * a bot's proposal (`inbox.respond`), set the secret
 * it asked for, mark the Node's item done or snooze it, archive the
 * Session, or open it.
 */
const Actions = ({ item }: { readonly item: InboxItem }) => (
  <div className="flex flex-col gap-y-3">
    {item.wait === undefined ? null : <RequestPeekCard wait={item.wait} />}
    {item.kind === "proposal" && item.node !== undefined ? (
      <BotProposal itemId={item.node.id} />
    ) : null}
    {item.secretName === undefined ? null : (
      <SecretAnswer name={item.secretName} />
    )}
    <div className="flex flex-wrap gap-2">
      <DoneAndSnooze item={item} />
      {item.place.sessionId === undefined ? null : (
        <Link
          className={cn(
            item.wait === undefined && item.node === undefined
              ? PRIMARY
              : BUTTON,
            "w-fit",
          )}
          href={targetOf(item.place)}
        >
          Open the Session
        </Link>
      )}
      <ArchiveSession item={item} />
    </div>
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
    {item.kind === "read" && item.node !== undefined ? (
      <MustRead itemId={item.node.id} />
    ) : null}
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
