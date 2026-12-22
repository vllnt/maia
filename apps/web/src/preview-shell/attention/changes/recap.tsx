"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { X } from "lucide-react";

import { runInBrowser, writeKey } from "../../../browser-store";
import type { PreviewData } from "../..";
import { pathOf } from "../../frame";

import {
  type Change,
  type ChangeKind,
  changesSince,
  encodeSeen,
  marksOf,
  routeOfWatched,
  type Seen,
  watchedOf,
} from "./changes";
import { markSeen, readSeen, seenKey, writeSeen } from "./last-seen";

const WORDS: Readonly<Record<ChangeKind, string>> = {
  failed: "Failed",
  finished: "Finished",
  replied: "New reply",
  waiting: "Waits on you",
};

const DOTS: Readonly<Record<ChangeKind, string>> = {
  failed: "bg-[oklch(var(--status-failed))]",
  finished: "bg-[oklch(var(--shell-text-muted))]",
  replied: "bg-[oklch(var(--shell-text-secondary))]",
  waiting: "bg-[oklch(var(--status-needs-you,var(--status-failed)))]",
};

/** The rows the recap lists before it counts the rest. */
const SHOWN = 6;

const unsubscribe = (): void => undefined;
const noSubscription = (): (() => void) => unsubscribe;

/** The look a page opened with: not read yet (the server render), none kept, or this browser's last look. */
type Opening =
  | { readonly kind: "none" }
  | { readonly kind: "pending" }
  | { readonly kind: "seen"; readonly seen: Seen };

const PENDING: Opening = { kind: "pending" };
const pending = () => PENDING;

/** The last look this browser kept for the Workspace, read once per Workspace. */
const useOpeningLook = (workspaceId: string): Opening => {
  const read = useMemo((): (() => Opening) => {
    const seen = runInBrowser(readSeen(workspaceId));
    const opening: Opening =
      seen === undefined ? { kind: "none" } : { kind: "seen", seen };
    return () => opening;
  }, [workspaceId]);
  return useSyncExternalStore(noSubscription, read, pending);
};

const RecapRow = ({
  change,
  onOpen,
}: {
  readonly change: Change;
  readonly onOpen: (change: Change) => void;
}) => (
  <li>
    <button
      className="flex w-full min-w-0 items-center gap-x-2 rounded-[var(--radius-control)] px-2 py-1 text-left outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
      onClick={() => {
        onOpen(change);
      }}
      type="button"
    >
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${DOTS[change.kind]}`}
      />
      <span className="min-w-0 flex-1 truncate text-[oklch(var(--shell-text-primary))]">
        {change.watched.session.title}
      </span>
      <span className="shrink-0 text-[oklch(var(--shell-text-secondary))]">
        {WORDS[change.kind]}
      </span>
    </button>
  </li>
);

/** The recap's card: its rows, Dismiss, and the quiet note on where the look lives. */
const RecapCard = ({
  changes,
  onDismiss,
  onOpen,
}: {
  readonly changes: readonly Change[];
  readonly onDismiss: () => void;
  readonly onOpen: (change: Change) => void;
}) => {
  const more = changes.length - SHOWN;
  return (
    <section
      aria-label="While you were away"
      className="mx-auto w-full max-w-[56rem] shrink-0 px-[var(--shell-chat-pad-x)] pt-4 text-[length:var(--shell-fs-row)]"
    >
      <div className="rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-2 py-2">
        <header className="flex items-center gap-x-2 px-2 pb-1">
          <h2 className="flex-1 font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]">
            While you were away
          </h2>
          <button
            aria-label="Dismiss the recap"
            className="grid size-6 place-items-center rounded-[var(--radius-control)] text-[oklch(var(--shell-text-secondary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
            onClick={onDismiss}
            type="button"
          >
            <X aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
          </button>
        </header>
        <ul>
          {changes.slice(0, SHOWN).map((change) => (
            <RecapRow
              change={change}
              key={change.watched.session.id}
              onOpen={onOpen}
            />
          ))}
        </ul>
        <p className="px-2 pt-1 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-muted))]">
          {more > 0 ? `${String(more)} more since your last look. ` : ""}
          Your last look stays in this browser; other devices keep their own.
        </p>
      </div>
    </section>
  );
};

/**
 * "While you were away" at the top of a Workspace's Home: each Session that
 * changed since this browser last looked (a new reply, finished, failed,
 * waiting on you). The first visit keeps a look and shows nothing. Dismiss
 * keeps the Sessions as they stand now; opening one marks it seen. The look
 * stays in this browser: a look shared by a person's devices needs the Node
 * to keep it (N3).
 */
export const AwayRecap = ({
  data,
  onOpen,
  workspaceId,
}: {
  readonly data: Pick<PreviewData, "looseSessions" | "projects">;
  readonly onOpen: (path: string) => void;
  readonly workspaceId: string;
}) => {
  const opening = useOpeningLook(workspaceId);
  const [dismissed, setDismissed] = useState<string>();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const watched = watchedOf(data, workspaceId);
  const first = opening.kind === "none";
  const now = encodeSeen(marksOf(watched));
  useEffect(() => {
    // This browser's first look keeps the Sessions as the person sees them, so the next visit has one.
    if (first) runInBrowser(writeKey(seenKey(workspaceId), now));
  }, [first, now, workspaceId]);
  if (opening.kind !== "seen" || dismissed === workspaceId) return null;
  const changes = changesSince(opening.seen, watched).filter(
    ({ watched: { session } }) => !opened.has(session.id),
  );
  if (changes.length === 0) return null;
  return (
    <RecapCard
      changes={changes}
      onDismiss={() => {
        runInBrowser(writeSeen(workspaceId, marksOf(watched)));
        setDismissed(workspaceId);
      }}
      onOpen={(change) => {
        runInBrowser(markSeen(workspaceId, marksOf([change.watched])));
        setOpened((set) => new Set(set).add(change.watched.session.id));
        onOpen(pathOf(routeOfWatched(change.watched)));
      }}
    />
  );
};
