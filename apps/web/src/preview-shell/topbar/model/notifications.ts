/**
 * Pure reads of the Inbox list: the rows the bell previews, the latest items
 * it lists, the unread count it carries and the read marks. The list arrives
 * newest first.
 */

import { ageOf } from "../../goals";
import type { InboxItem } from "../../inbox";

import type { NotificationItem, NotificationKind } from "./model";

/** What a screen reader hears before a notification's title. */
export const KIND_LABEL: Readonly<Record<NotificationKind, string>> = {
  approval: "Approval",
  assignment: "Assignment",
  drift: "Goal",
  failure: "Failure",
  finished: "Finished",
  mention: "Mention",
  proposal: "Proposal",
  question: "Question",
  read: "To read",
  review: "Review",
  secret: "Secret",
};

/** The age as the bell prints it: `40m ago`, or `now` inside the first minute. */
const whenOf = (at: string, now: string): string => {
  const age = ageOf(at, now);
  return age === "now" ? age : `${age} ago`;
};

/** What the bell needs to turn Inbox items into rows. */
export type NotificationContext = {
  /** Where every row goes: the Inbox page. */
  readonly href: string;
  /** The actor's display name; the id when the roster lacks them. */
  readonly nameOf: (actorId: string) => string;
  /** The ISO time the ages count from. */
  readonly now: string;
};

/**
 * The Inbox's open items as bell rows, newest first: the actor's name and
 * what they ask, the quoted detail, and the Inbox's own unread mark. Done and
 * snoozed items stay out, so the rows' unread count equals the Inbox counter.
 */
export const notificationsOf = (
  items: readonly InboxItem[],
  { href, nameOf, now }: NotificationContext,
): readonly NotificationItem[] =>
  items
    .filter(({ state }) => state === "open")
    .toSorted((left, right) => Date.parse(right.at) - Date.parse(left.at))
    .map((item) => ({
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      href,
      id: item.id,
      kind: item.kind,
      read: !item.unread,
      title: `${nameOf(item.actorId)} ${item.summary}`,
      when: whenOf(item.at, now),
    }));

export const unreadCountOf = (items: readonly NotificationItem[]): number =>
  items.filter(({ read }) => !read).length;

/** The number of items the bell's preview lists; the Inbox page lists them all. */
export const INBOX_PREVIEW_LIMIT = 5;

/** The first items of the list, which the Inbox keeps newest first. */
export const latestOf = (
  items: readonly NotificationItem[],
  limit = INBOX_PREVIEW_LIMIT,
): readonly NotificationItem[] => items.slice(0, limit);

/** The count on the bell: nothing for none, `9+` above nine. */
export const badgeOf = (unread: number): string | undefined => {
  if (unread <= 0) return undefined;
  return unread > 9 ? "9+" : String(unread);
};

/** The bell's accessible name, with the count a person would hear. */
export const bellLabelOf = (unread: number): string =>
  unread <= 0 ? "Inbox" : `Inbox, ${unread} unread`;

/**
 * The rows the bell shows: the latest list the bar gave, with the read
 * marks the person set on this bell. The marks name rows by id, so a list
 * that arrives later keeps them and brings its new rows unread.
 */
export const withReadMarks = (
  items: readonly NotificationItem[],
  read: ReadonlySet<string>,
): readonly NotificationItem[] =>
  items.map((item) =>
    item.read || !read.has(item.id) ? item : { ...item, read: true },
  );
