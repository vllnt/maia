import { describe, expect, it } from "vitest";

import {
  MESSAGE_ROW_LIMIT,
  messageGroupOf,
  type MessageHit,
  searchTextOf,
  segmentsOf,
} from "./messages";
import { type LauncherItem, rankLauncher } from "./rank";

const session = (id: string, title: string): LauncherItem => ({
  id: `session:${id}`,
  keywords: [],
  kind: "session",
  shortcut: [],
  subtitle: "Pantry",
  target: {
    kind: "go",
    route: {
      kind: "session",
      projectId: "project_1",
      sessionId: id,
      workspaceId: "workspace_1",
    },
  },
  title,
});

const hit = (sessionId: string, text: string, start = 0): MessageHit => ({
  sessionId,
  snippet: { ranges: [{ end: start + 4, start }], text },
});

const ITEMS = [
  session("s1", "Deploy the node"),
  session("s2", "Fix the build"),
  session("s3", "Notes"),
];

describe("what the launcher finds by what was said in a Session", () => {
  it("finds no Session by a word that only a message holds, without the Node's hits", () => {
    expect(rankLauncher(ITEMS, "rollout", [])).toEqual([]);
  });

  it("lists a Session the Node found by a message, with the snippet, the Session's title and the matched range", () => {
    const [group] = messageGroupOf(
      ITEMS,
      [],
      [hit("s2", "run the rollout now", 8)],
    );
    expect(group?.id).toBe("messages");
    expect(group?.items).toHaveLength(1);
    const [row] = group?.items ?? [];
    expect(row).toMatchObject({
      id: "session:s2",
      kind: "session",
      matches: [{ end: 12, start: 8 }],
      subtitle: "Fix the build",
      title: "run the rollout now",
    });
    expect(row?.target).toEqual(ITEMS[1]?.target);
  });

  it("opens the Session the sidebar lists: the row takes the target of the Session's own row", () => {
    const [group] = messageGroupOf(ITEMS, [], [hit("s3", "ship it")]);
    expect(group?.items[0]?.target).toEqual(ITEMS[2]?.target);
  });

  it("drops a hit for a Session the sidebar does not list", () => {
    expect(messageGroupOf(ITEMS, [], [hit("gone", "the rollout")])).toEqual([]);
  });

  it("lists a Session once, at its first hit, and never again when the title search already shows it", () => {
    const shown = rankLauncher(ITEMS, "deploy", []);
    const group = messageGroupOf(ITEMS, shown, [
      hit("s1", "deploy the node"),
      hit("s2", "first deploy"),
      hit("s2", "second deploy"),
    ]);
    expect(group[0]?.items.map(({ id }) => id)).toEqual(["session:s2"]);
    expect(group[0]?.items[0]?.title).toBe("first deploy");
  });

  it("holds the group to the rows of one group", () => {
    const many = Array.from({ length: MESSAGE_ROW_LIMIT + 4 }, (_, index) =>
      session(`m${String(index)}`, `Session ${String(index)}`),
    );
    const group = messageGroupOf(
      many,
      [],
      many.map(({ id }) => hit(id.replace("session:", ""), "a rollout")),
    );
    expect(group[0]?.items).toHaveLength(MESSAGE_ROW_LIMIT);
  });
});

describe("the words the launcher sends to the Node", () => {
  it("sends the trimmed text of a query of two characters or more", () => {
    expect(searchTextOf("  rollout  ")).toBe("rollout");
    expect(searchTextOf("de")).toBe("de");
  });

  it("sends nothing for an empty or one-character query, or a query with a typed filter", () => {
    expect(searchTextOf("")).toBeUndefined();
    expect(searchTextOf(" d ")).toBeUndefined();
    expect(searchTextOf("s:failed rollout")).toBeUndefined();
    expect(searchTextOf("p:pantry")).toBeUndefined();
  });

  it("sends each run of white space and control characters as one space", () => {
    expect(searchTextOf("deploy\t\u0001  node")).toBe("deploy node");
  });

  it("sends nothing for text over the Node's limit of 256 bytes", () => {
    expect(searchTextOf("a".repeat(256))).toBe("a".repeat(256));
    expect(searchTextOf("a".repeat(257))).toBeUndefined();
    expect(searchTextOf("é".repeat(129))).toBeUndefined();
  });
});

describe("the runs of a row's title", () => {
  it("marks each matched range and keeps the text between them", () => {
    expect(
      segmentsOf("run the rollout now", [
        { end: 7, start: 4 },
        { end: 15, start: 8 },
      ]),
    ).toEqual([
      { marked: false, start: 0, text: "run " },
      { marked: true, start: 4, text: "the" },
      { marked: false, start: 7, text: " " },
      { marked: true, start: 8, text: "rollout" },
      { marked: false, start: 15, text: " now" },
    ]);
  });

  it("prints a title with no range, or only ranges outside it, as one run", () => {
    const plain = [{ marked: false, start: 0, text: "Deploy" }];
    expect(segmentsOf("Deploy", [])).toEqual(plain);
    expect(segmentsOf("Deploy", [{ end: 40, start: 30 }])).toEqual(plain);
    expect(segmentsOf("Deploy", [{ end: 3, start: 3 }])).toEqual(plain);
  });

  it("ignores a range that overlaps the one before it", () => {
    expect(
      segmentsOf("abcdef", [
        { end: 4, start: 1 },
        { end: 6, start: 3 },
      ]),
    ).toEqual([
      { marked: false, start: 0, text: "a" },
      { marked: true, start: 1, text: "bcd" },
      { marked: false, start: 4, text: "ef" },
    ]);
  });
});
