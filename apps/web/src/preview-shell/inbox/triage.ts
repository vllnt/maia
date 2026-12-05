/** The Inbox's pure triage: filters, counts, keys and the state change of each action. */

import type {
  InboxFilter,
  InboxItem,
  InboxKeyAction,
  InboxKind,
} from "./model";

export const INBOX_FILTERS: readonly {
  readonly id: InboxFilter;
  readonly label: string;
}[] = [
  { id: "all", label: "All" },
  { id: "mentions", label: "Mentions" },
  { id: "approvals", label: "Approvals" },
  { id: "assigned", label: "Assigned to me" },
];

const FILTER_KINDS: Readonly<
  Record<Exclude<InboxFilter, "all">, readonly InboxKind[]>
> = {
  approvals: ["approval", "proposal"],
  assigned: ["assignment", "review"],
  mentions: ["mention"],
};

/** The filter a `?filter=` value names; All for anything else. */
export const inboxFilterOf = (value?: string): InboxFilter =>
  INBOX_FILTERS.find(({ id }) => id === value)?.id ?? "all";

const newestFirst = (left: InboxItem, right: InboxItem) =>
  right.at.localeCompare(left.at);

/** The open items a filter shows, newest first. */
export const inboxViewOf = (
  items: readonly InboxItem[],
  filter: InboxFilter,
): readonly InboxItem[] =>
  items
    .filter((item) => {
      if (item.state !== "open") return false;
      return filter === "all" || FILTER_KINDS[filter].includes(item.kind);
    })
    .toSorted(newestFirst);

/** The number of items each tab holds. */
export const inboxCountsOf = (
  items: readonly InboxItem[],
): Readonly<Record<InboxFilter, number>> => {
  const count = (filter: InboxFilter) => inboxViewOf(items, filter).length;
  return {
    all: count("all"),
    approvals: count("approvals"),
    assigned: count("assigned"),
    mentions: count("mentions"),
  };
};

/** The one counter of the rail row, the bell and the page title: open items not read yet. */
export const inboxBadgeOf = (items: readonly InboxItem[]) =>
  items.filter(({ state, unread }) => state === "open" && unread).length;

/**
 * What the person may mark on this page alone: read or unread, a marker of
 * their own. Done and Snooze change the Node's item (`inbox.settle`,
 * `inbox.snooze`) through the frame's Undo.
 */
export type TriageAction = "open" | "toggle-unread";

/** The items after one action on `id`: open marks it read, toggle-unread flips the dot. */
export const triageItem = (
  items: readonly InboxItem[],
  { action, id }: { readonly action: TriageAction; readonly id: string },
): readonly InboxItem[] =>
  items.map((item) =>
    item.id === id
      ? { ...item, unread: action === "toggle-unread" ? !item.unread : false }
      : item,
  );

/** The active row after the list changed: the same index, clamped; -1 for an empty list. */
export const clampActive = (active: number, length: number) =>
  length === 0 ? -1 : Math.min(Math.max(active, 0), length - 1);

const KEYS: Readonly<Record<string, InboxKeyAction>> = {
  arrowdown: "next",
  arrowup: "previous",
  d: "done",
  e: "archive",
  enter: "open",
  h: "snooze",
  j: "next",
  k: "previous",
  u: "toggle-unread",
};

/**
 * When a snoozed item comes back: 9:00 tomorrow on the person's own clock,
 * the one default (no picker), from the Node's last read.
 */
export const snoozeUntilOf = (now: string): string => {
  const at = new Date(now);
  at.setDate(at.getDate() + 1);
  at.setHours(9, 0, 0, 0);
  return at.toISOString();
};

/** The triage key of a press: j/k move, u unread, Enter opens, d done, h snooze, e archive. Typing and modifiers leave it alone. */
export const inboxKeyOf = ({
  altKey,
  ctrlKey,
  key,
  metaKey,
  typing,
}: {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly key: string;
  readonly metaKey: boolean;
  readonly typing: boolean;
}): InboxKeyAction | undefined =>
  typing || altKey || ctrlKey || metaKey ? undefined : KEYS[key.toLowerCase()];
