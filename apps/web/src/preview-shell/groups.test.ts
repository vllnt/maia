import { describe, expect, it } from "vitest";

import { groupOf, groupSessions } from "./groups";
import type { SessionRow, SessionStatus } from "./model";
import { PREVIEW_DATA } from "./testing/workspace";

const session = (id: string, status: SessionStatus): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status,
  statusLine: "",
  title: id,
  when: "1m ago",
});

describe("groupOf", () => {
  it.each([
    ["needs-you", "needs-you"],
    ["failed", "needs-you"],
    ["running", "working"],
    ["idle", "idle"],
    ["unread", "idle"],
    ["done", "done"],
  ] as const)("puts %s in %s", (status, group) => {
    expect(groupOf(status)).toBe(group);
  });
});

describe("groupSessions", () => {
  it("orders the sections and keeps the input order inside each", () => {
    const groups = groupSessions([
      session("a", "done"),
      session("b", "idle"),
      session("c", "needs-you"),
      session("d", "unread"),
      session("e", "running"),
      session("f", "failed"),
    ]);
    expect(
      groups.map(({ label, sessions }) => [
        label,
        sessions.map(({ id }) => id),
      ]),
    ).toEqual([
      ["NEEDS YOU", ["c", "f"]],
      ["WORKING", ["e"]],
      ["READY", ["b", "d"]],
      ["FINISHED", ["a"]],
    ]);
  });

  it("leaves out an empty section and returns none for no Sessions", () => {
    expect(groupSessions([session("a", "done")]).map(({ id }) => id)).toEqual([
      "done",
    ]);
    expect(groupSessions([])).toEqual([]);
  });

  it("counts the first mock Project as the reference shows it", () => {
    const [first] = PREVIEW_DATA.projects;
    expect(
      groupSessions(first?.sessions ?? []).map(({ id, sessions }) => [
        id,
        sessions.length,
      ]),
    ).toEqual([
      ["needs-you", 1],
      ["working", 1],
      ["idle", 2],
      ["done", 3],
    ]);
  });

  it("lists what needs you first, then PINNED, and ARCHIVED last", () => {
    const groups = groupSessions([
      { ...session("a", "done"), archived: true },
      { ...session("b", "idle"), pinned: true },
      { ...session("c", "needs-you"), pinned: true },
      session("d", "running"),
      { ...session("e", "failed"), archived: true, pinned: true },
    ]);
    expect(
      groups.map(({ label, sessions }) => [
        label,
        sessions.map(({ id }) => id),
      ]),
    ).toEqual([
      ["NEEDS YOU", ["c"]],
      ["PINNED", ["b"]],
      ["WORKING", ["d"]],
      ["ARCHIVED", ["a", "e"]],
    ]);
  });

  it("lists a snoozed Session under SNOOZED, whatever its status, before ARCHIVED", () => {
    const until = "2026-12-09T09:00:00.000Z";
    const groups = groupSessions([
      { ...session("a", "needs-you"), snoozedUntil: until },
      { ...session("b", "idle"), pinned: true, snoozedUntil: until },
      { ...session("c", "done"), archived: true, snoozedUntil: until },
      session("d", "idle"),
    ]);
    expect(
      groups.map(({ label, sessions }) => [
        label,
        sessions.map(({ id }) => id),
      ]),
    ).toEqual([
      ["READY", ["d"]],
      ["SNOOZED", ["a", "b"]],
      ["ARCHIVED", ["c"]],
    ]);
  });
});
