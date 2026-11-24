import { describe, expect, it } from "vitest";

import { entryOf } from "../testing/session-fixtures";

import {
  focusedSessionOf,
  groupThreads,
  majorSessionOf,
  needsYouCount,
  subSessionsOf,
  titleOf,
  UNTITLED,
} from "./threads";

const idsOf = (
  entries: readonly { readonly session: { readonly id: string } }[],
) => entries.map(({ session }) => session.id);

describe("majorSessionOf", () => {
  it("is undefined for a project without Sessions", () => {
    expect(majorSessionOf([])).toBeUndefined();
  });

  it("is the newest Session by creation", () => {
    const entries = [
      entryOf({ createdAt: "2026-11-20T08:00:00.000Z", id: "session_old" }),
      entryOf({ createdAt: "2026-11-22T08:00:00.000Z", id: "session_new" }),
      entryOf({ createdAt: "2026-11-21T08:00:00.000Z", id: "session_mid" }),
    ];
    expect(majorSessionOf(entries)?.session.id).toBe("session_new");
  });

  it("breaks a tie by identifier, so the choice never flips between reads", () => {
    const entries = [
      entryOf({ id: "session_a" }),
      entryOf({ id: "session_b" }),
    ];
    expect(majorSessionOf(entries)?.session.id).toBe("session_b");
    expect(majorSessionOf([...entries].reverse())?.session.id).toBe(
      "session_b",
    );
  });

  it("does not reorder the list it reads", () => {
    const entries = [
      entryOf({ createdAt: "2026-11-20T08:00:00.000Z", id: "session_old" }),
      entryOf({ createdAt: "2026-11-22T08:00:00.000Z", id: "session_new" }),
    ];
    majorSessionOf(entries);
    expect(idsOf(entries)).toEqual(["session_old", "session_new"]);
  });
});

describe("titleOf", () => {
  it("is the title the record carries", () => {
    expect(titleOf(entryOf({ title: "Fix the flaky test" }))).toBe(
      "Fix the flaky test",
    );
  });

  it("names a Session without a title as untitled", () => {
    expect(titleOf(entryOf())).toBe(UNTITLED);
  });
});

describe("focusedSessionOf", () => {
  const entries = [
    entryOf({ createdAt: "2026-11-20T08:00:00.000Z", id: "session_old" }),
    entryOf({ createdAt: "2026-11-22T08:00:00.000Z", id: "session_new" }),
  ];

  it("is the Session the address names when the project has it", () => {
    expect(focusedSessionOf(entries, "session_old")?.session.id).toBe(
      "session_old",
    );
  });

  it("falls back to the major Session when the address names none or another project's", () => {
    expect(focusedSessionOf(entries)?.session.id).toBe("session_new");
    expect(focusedSessionOf(entries, "session_elsewhere")?.session.id).toBe(
      "session_new",
    );
  });

  it("is undefined for a project without Sessions", () => {
    expect(focusedSessionOf([], "session_old")).toBeUndefined();
  });
});

describe("subSessionsOf", () => {
  it("lists every Session but the major one, most recently active first", () => {
    const entries = [
      entryOf({
        createdAt: "2026-11-22T08:00:00.000Z",
        id: "session_major",
      }),
      entryOf({
        createdAt: "2026-11-20T08:00:00.000Z",
        id: "session_a",
        updatedAt: "2026-11-23T09:00:00.000Z",
      }),
      entryOf({
        createdAt: "2026-11-21T08:00:00.000Z",
        id: "session_b",
        updatedAt: "2026-11-23T10:00:00.000Z",
      }),
    ];
    expect(idsOf(subSessionsOf(entries))).toEqual(["session_b", "session_a"]);
  });

  it("is empty for a project with one Session", () => {
    expect(subSessionsOf([entryOf()])).toEqual([]);
  });
});

describe("groupThreads", () => {
  it("groups Sessions into the four sections, each newest activity first", () => {
    const entries = [
      entryOf({ id: "session_q", status: "question" }),
      entryOf({
        id: "session_w1",
        status: "working",
        updatedAt: "2026-11-23T09:00:00.000Z",
      }),
      entryOf({
        id: "session_w2",
        status: "working",
        updatedAt: "2026-11-23T10:00:00.000Z",
      }),
      entryOf({ id: "session_i", status: "idle" }),
      entryOf({ id: "session_d", status: "done" }),
    ];
    const groups = groupThreads(entries);
    expect(idsOf(groups.needsYou)).toEqual(["session_q"]);
    expect(idsOf(groups.working)).toEqual(["session_w2", "session_w1"]);
    expect(idsOf(groups.idle)).toEqual(["session_i"]);
    expect(idsOf(groups.done)).toEqual(["session_d"]);
  });

  it("gives every Session exactly one section", () => {
    const entries = [
      entryOf({ id: "session_a", status: "error" }),
      entryOf({ id: "session_b", status: "idle" }, "settled_unreviewed"),
      entryOf({ id: "session_c", state: "stopped" }),
    ];
    const groups = groupThreads(entries);
    const placed = Object.values(groups).flatMap(idsOf);
    expect(placed.toSorted()).toEqual(["session_a", "session_b", "session_c"]);
  });

  it("returns empty sections for no Sessions", () => {
    expect(groupThreads([])).toEqual({
      done: [],
      idle: [],
      needsYou: [],
      working: [],
    });
  });
});

describe("needsYouCount", () => {
  it("counts the Sessions that wait on a person", () => {
    expect(
      needsYouCount([
        entryOf({ id: "session_a", status: "question" }),
        entryOf({ id: "session_b", status: "working" }, "stalled"),
        entryOf({ id: "session_c", status: "working" }),
        entryOf({ id: "session_d", status: "done" }, "settled_unreviewed"),
      ]),
    ).toBe(2);
  });

  it("is zero for none", () => {
    expect(needsYouCount([])).toBe(0);
  });
});
