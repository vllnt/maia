import { describe, expect, it } from "vitest";

import type { InboxItem } from "../../inbox";
import { inboxBadgeOf } from "../../inbox";

import type { NotificationItem } from "./model";
import {
  badgeOf,
  bellLabelOf,
  INBOX_PREVIEW_LIMIT,
  latestOf,
  notificationsOf,
  unreadCountOf,
  withReadMarks,
} from "./notifications";

const item = (
  id: string,
  kind: NotificationItem["kind"],
  read = false,
): NotificationItem => ({
  href: `/preview/${id}`,
  id,
  kind,
  read,
  title: id,
  when: "1h ago",
});

const MIXED = [
  item("done-1", "mention", true),
  item("ask-1", "question"),
  item("boom", "approval"),
  item("ok-2", "review", true),
  item("done-2", "assignment"),
];

const NOW = "2026-11-25T12:00:00.000Z";
const minutesAgo = (minutes: number) =>
  new Date(Date.parse(NOW) - minutes * 60_000).toISOString();

const entry = (
  id: string,
  options: Partial<InboxItem> & { readonly minutes?: number } = {},
): InboxItem => {
  const { minutes = 10, ...rest } = options;
  return {
    actorId: "agent-release",
    at: minutesAgo(minutes),
    id,
    kind: "question",
    place: { workspaceId: "w" },
    state: "open",
    summary: "asked you a question",
    unread: true,
    ...rest,
  };
};

const CONTEXT = {
  href: "/preview/w/w/inbox",
  nameOf: (actorId: string) =>
    actorId === "agent-release" ? "Release" : actorId,
  now: NOW,
};

describe("notificationsOf", () => {
  it("lists the open items newest first with the actor, the ask and the age", () => {
    const rows = notificationsOf(
      [entry("old", { minutes: 90 }), entry("new", { minutes: 4 })],
      CONTEXT,
    );
    expect(rows.map(({ id }) => id)).toEqual(["new", "old"]);
    expect(rows[0]).toEqual({
      href: "/preview/w/w/inbox",
      id: "new",
      kind: "question",
      read: false,
      title: "Release asked you a question",
      when: "4m ago",
    });
    expect(rows[1]?.when).toBe("1h ago");
  });

  it("leaves done and snoozed items out", () => {
    const rows = notificationsOf(
      [
        entry("open"),
        entry("done", { state: "done" }),
        entry("later", { state: "snoozed" }),
      ],
      CONTEXT,
    );
    expect(rows.map(({ id }) => id)).toEqual(["open"]);
  });

  it("carries the quoted detail and the read mark, and falls back to the actor id", () => {
    const [row] = notificationsOf(
      [entry("a", { actorId: "someone", detail: "Which one?", unread: false })],
      CONTEXT,
    );
    expect(row?.detail).toBe("Which one?");
    expect(row?.read).toBe(true);
    expect(row?.title).toBe("someone asked you a question");
  });

  it("prints an item from the last minute as now", () => {
    const [row] = notificationsOf([entry("a", { minutes: 0 })], CONTEXT);
    expect(row?.when).toBe("now");
  });

  it("counts unread rows exactly as the Inbox counter does", () => {
    const items = [
      entry("a"),
      entry("b", { unread: false }),
      entry("c", { state: "done" }),
      entry("d", { state: "snoozed" }),
      entry("e", { kind: "mention" }),
    ];
    expect(unreadCountOf(notificationsOf(items, CONTEXT))).toBe(
      inboxBadgeOf(items),
    );
  });

  it("leaves the input as it was", () => {
    const items = [entry("a", { minutes: 90 }), entry("b", { minutes: 4 })];
    notificationsOf(items, CONTEXT);
    expect(items.map(({ id }) => id)).toEqual(["a", "b"]);
  });
});

describe("latestOf", () => {
  const many = ["a", "b", "c", "d", "e", "f", "g"].map((id) =>
    item(id, "mention"),
  );

  it("keeps the first five items, in order, by default", () => {
    expect(latestOf(many).map(({ id }) => id)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
    expect(INBOX_PREVIEW_LIMIT).toBe(5);
  });

  it("keeps a short list whole and takes a limit", () => {
    expect(latestOf(many.slice(0, 2))).toHaveLength(2);
    expect(latestOf(many, 1).map(({ id }) => id)).toEqual(["a"]);
    expect(latestOf([])).toEqual([]);
  });

  it("leaves the input as it was", () => {
    latestOf(many);
    expect(many).toHaveLength(7);
  });
});

describe("unreadCountOf", () => {
  it("counts the items not read yet", () => {
    expect(unreadCountOf(MIXED)).toBe(3);
    expect(unreadCountOf([])).toBe(0);
  });
});

describe("badgeOf and bellLabelOf", () => {
  it("shows no badge for none and the number up to nine", () => {
    expect(badgeOf(0)).toBeUndefined();
    expect(badgeOf(1)).toBe("1");
    expect(badgeOf(9)).toBe("9");
  });

  it("caps the badge at 9+", () => {
    expect(badgeOf(10)).toBe("9+");
    expect(badgeOf(120)).toBe("9+");
  });

  it("names the bell with the unread count a screen reader hears", () => {
    expect(bellLabelOf(0)).toBe("Inbox");
    expect(bellLabelOf(12)).toBe("Inbox, 12 unread");
  });
});

describe("withReadMarks", () => {
  it("marks the rows the person read, by id, and leaves the others", () => {
    const marked = withReadMarks(MIXED, new Set(["ask-1"]));
    expect(marked.find(({ id }) => id === "ask-1")?.read).toBe(true);
    expect(unreadCountOf(marked)).toBe(2);
    expect(unreadCountOf(MIXED)).toBe(3);
    expect(withReadMarks(MIXED, new Set(["nope"]))).toEqual(MIXED);
  });

  it("counts the rows of a list that arrives after the bell first showed, keeping the marks", () => {
    // The bar gives no rows before the Node's first answer, then the waiting Sessions.
    expect(unreadCountOf(withReadMarks([], new Set()))).toBe(0);
    const later = [...MIXED, item("ask-2", "question")];
    const marks = new Set(["ask-1"]);
    expect(unreadCountOf(withReadMarks(later, marks))).toBe(3);
    expect(
      unreadCountOf(withReadMarks(later, new Set(later.map(({ id }) => id)))),
    ).toBe(0);
  });
});
