import { describe, expect, it } from "vitest";

import { inboxMockOf } from "../../testing/workspace";

import type { InboxItem } from "./model";
import {
  clampActive,
  inboxBadgeOf,
  inboxCountsOf,
  inboxFilterOf,
  inboxKeyOf,
  inboxViewOf,
  snoozeUntilOf,
  triageItem,
} from "./triage";

const items = inboxMockOf("maia-labs");
const idsOf = (list: readonly InboxItem[]) => list.map(({ id }) => id);

describe("inboxViewOf", () => {
  it("shows open items newest first and leaves snoozed and done ones out of All", () => {
    const all = inboxViewOf(items, "all");
    expect(all.every(({ state }) => state === "open")).toBe(true);
    expect(idsOf(all)[0]).toBe("in-approve-tag");
    expect(idsOf(all)).not.toContain("in-assign-feedback");
  });

  it("filters Mentions, Approvals (with proposals) and Assigned (with reviews)", () => {
    expect(
      new Set(inboxViewOf(items, "mentions").map(({ kind }) => kind)),
    ).toEqual(new Set(["mention"]));
    expect(
      new Set(inboxViewOf(items, "approvals").map(({ kind }) => kind)),
    ).toEqual(new Set(["approval", "proposal"]));
    expect(
      new Set(inboxViewOf(items, "assigned").map(({ kind }) => kind)),
    ).toEqual(new Set(["assignment", "review"]));
  });
});

describe("counts", () => {
  it("counts each tab and badges only open unread items", () => {
    expect(inboxCountsOf(items)).toEqual({
      all: 7,
      approvals: 2,
      assigned: 2,
      mentions: 2,
    });
    expect(inboxBadgeOf(items)).toBe(4);
  });
});

describe("triageItem", () => {
  it("marks read on open, flips the dot with u and keeps the item open", () => {
    const opened = triageItem(items, { action: "open", id: "in-approve-tag" });
    expect(opened[0]).toMatchObject({ state: "open", unread: false });
    expect(
      triageItem(opened, { action: "toggle-unread", id: "in-approve-tag" })[0]
        ?.unread,
    ).toBe(true);
  });
});

const press = (key: string, typing = false) =>
  inboxKeyOf({ altKey: false, ctrlKey: false, key, metaKey: false, typing });

describe("keys", () => {
  it("maps j, k, u, Enter, d (done), h (snooze) and e (archive), leaves the rest, and ignores typing", () => {
    expect(
      ["j", "k", "U", "Enter", "d", "H", "E", "s"].map((key) => press(key)),
    ).toEqual([
      "next",
      "previous",
      "toggle-unread",
      "open",
      "done",
      "snooze",
      "archive",
      undefined,
    ]);
    expect(press("u", true)).toBeUndefined();
  });

  it("snoozes until 9:00 tomorrow, the person's own morning", () => {
    expect(snoozeUntilOf(new Date(2026, 11, 4, 22, 30).toISOString())).toBe(
      new Date(2026, 11, 5, 9).toISOString(),
    );
    expect(snoozeUntilOf(new Date(2026, 11, 31, 1).toISOString())).toBe(
      new Date(2027, 0, 1, 9).toISOString(),
    );
  });

  it("keeps the active row in range after the list shrinks", () => {
    expect(clampActive(5, 3)).toBe(2);
    expect(clampActive(1, 0)).toBe(-1);
  });
});

describe("inboxFilterOf", () => {
  it("reads a known filter and falls back to All", () => {
    expect(inboxFilterOf("approvals")).toBe("approvals");
    expect(inboxFilterOf("done")).toBe("all");
    expect(inboxFilterOf("nope")).toBe("all");
    expect(inboxFilterOf()).toBe("all");
  });
});
