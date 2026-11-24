import { describe, expect, it } from "vitest";

import { entryOf } from "../testing/session-fixtures";

import { matchesFilter, treeOf } from "./model";

const NOW = Date.parse("2026-11-23T10:00:00.000Z");

const ONE = { id: "project_one", name: "Web fixture" };
const TWO = { id: "project/two", name: "Second" };

const ENTRIES = [
  entryOf({
    createdAt: "2026-11-23T07:00:00.000Z",
    id: "session_major",
    status: "approval",
    title: "Main thread",
    updatedAt: "2026-11-23T09:59:00.000Z",
  }),
  entryOf({
    createdAt: "2026-11-22T07:00:00.000Z",
    id: "session_question",
    status: "question",
    title: "Which database?",
    updatedAt: "2026-11-23T09:41:00.000Z",
  }),
  entryOf({
    createdAt: "2026-11-21T07:00:00.000Z",
    id: "session_error",
    state: "failed",
    status: "error",
    title: "Fix the flaky test",
    updatedAt: "2026-11-23T09:00:00.000Z",
  }),
  entryOf({
    createdAt: "2026-11-20T07:00:00.000Z",
    id: "session_working",
    status: "working",
    updatedAt: "2026-11-22T22:00:00.000Z",
  }),
];

const input = {
  now: NOW,
  projects: [ONE, TWO],
  sessions: new Map([[ONE.id, ENTRIES]]),
};

describe("treeOf", () => {
  it("lists every project, a project without read Sessions listing none", () => {
    const tree = treeOf(input);
    expect(tree.map(({ id }) => id)).toStrictEqual([ONE.id, TWO.id]);
    expect(tree[1]?.sessions).toStrictEqual([]);
    expect(tree[1]?.needsYou).toBe(0);
    expect(tree[1]?.href).toBe("/sessions?project=project%2Ftwo");
  });

  it("nests every Session but the major one, most recently active first", () => {
    const [one] = treeOf(input);
    expect(one?.sessions.map(({ id }) => id)).toStrictEqual([
      "session_question",
      "session_error",
      "session_working",
    ]);
  });

  it("marks what waits on a person, and counts the age of each Session", () => {
    const [one] = treeOf(input);
    expect(
      one?.sessions.map(({ age, mark, title }) => ({ age, mark, title })),
    ).toStrictEqual([
      { age: "19m", mark: "input", title: "Which database?" },
      { age: "1h", mark: "blocked", title: "Fix the flaky test" },
      { age: "12h", mark: undefined, title: "Untitled session" },
    ]);
  });

  it("opens each Session by its own address", () => {
    const [one] = treeOf(input);
    expect(one?.sessions[0]?.href).toBe(
      "/sessions?project=project_one&session=session_question",
    );
  });

  it("counts what waits on a person across the whole project, the major Session included", () => {
    expect(treeOf(input)[0]?.needsYou).toBe(3);
  });

  it("marks the active project, and the Session the centre shows only inside it", () => {
    const tree = treeOf({
      ...input,
      activeId: ONE.id,
      focusedId: "session_error",
    });
    expect(tree.map(({ current }) => current)).toStrictEqual([true, false]);
    expect(tree[0]?.sessions.map(({ current }) => current)).toStrictEqual([
      false,
      true,
      false,
    ]);
    const elsewhere = treeOf({
      ...input,
      activeId: TWO.id,
      focusedId: "session_error",
    });
    expect(elsewhere[0]?.sessions.some(({ current }) => current)).toBe(false);
  });

  it("keeps the projects whose name holds the filter text, ignoring case", () => {
    expect(
      treeOf({ ...input, filter: "SEC" }).map(({ id }) => id),
    ).toStrictEqual([TWO.id]);
    expect(treeOf({ ...input, filter: "nothing" })).toStrictEqual([]);
    expect(treeOf({ ...input, filter: "  " })).toHaveLength(2);
  });

  it("lists no project while the Node lists none", () => {
    expect(
      treeOf({ now: NOW, projects: [], sessions: new Map() }),
    ).toStrictEqual([]);
  });
});

describe("matchesFilter", () => {
  it("keeps every name for a blank or missing filter", () => {
    expect(matchesFilter("Web fixture")).toBe(true);
    expect(matchesFilter("Web fixture", "")).toBe(true);
  });

  it("matches part of a name, ignoring case and surrounding space", () => {
    expect(matchesFilter("Web fixture", " FIX ")).toBe(true);
    expect(matchesFilter("Web fixture", "second")).toBe(false);
  });
});
