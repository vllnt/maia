import type { Session } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SESSION } from "../../../../testing/fixture-node.js";
import { heldTask, tasksRead } from "../testing/held-task-fixtures.js";
import {
  codingSession,
  runningSession,
} from "../testing/transcript-fixtures.js";

import {
  SessionListView,
  SESSIONS_LIMIT,
  type SessionsSnapshot,
  type SessionsState,
} from "./list.js";

const ready = (
  items = [codingSession()],
  rest: Partial<SessionsSnapshot> = {},
): SessionsState => ({
  status: "ready",
  value: { items, tasks: tasksRead([]), truncated: false, ...rest },
});

const listHtml = (state: SessionsState, selectedId?: string) =>
  renderToStaticMarkup(
    <SessionListView
      onSelect={vi.fn()}
      state={state}
      {...(selectedId === undefined ? {} : { selectedId })}
    />,
  );

describe("the Sessions list", () => {
  it("shows each Session as a button with its title, state, executor, branch and update time, and marks the open one", () => {
    const markup = listHtml(ready());
    expect(markup).toContain('<button class="session-row" type="button">');
    expect(markup).not.toContain("aria-current");
    expect(markup).toContain("Fix the flaky test");
    expect(markup).toContain('data-state="running"');
    expect(markup).toContain("codex-cli");
    expect(markup).toContain("<code>maia/session-one</code>");
    expect(markup).toContain("2026-10-02 12:00 UTC");
    expect(listHtml(ready(), "session_01")).toContain('aria-current="true"');
  });

  it("names a Session without a title by its id and shows no branch without a worktree", () => {
    const { title, ...untitled } = runningSession();
    const markup = listHtml(ready([untitled]));
    expect(markup).toContain("session_01");
    expect(markup).not.toContain("Branch");
  });

  it("says a Project without Sessions has none, and when the Node holds more than it lists", () => {
    const empty = listHtml(ready([]));
    expect(empty).toContain("No Sessions in this Project yet.");
    expect(empty).not.toContain("<button");
    expect(listHtml(ready([codingSession()], { truncated: true }))).toContain(
      `Showing the first ${String(SESSIONS_LIMIT)} Sessions.`,
    );
  });

  it("keeps the rows and says the last read failed when a later read failed", () => {
    const markup = listHtml(ready([codingSession()], { stale: "offline" }));
    expect(markup).toContain("Fix the flaky test");
    expect(markup).toContain("The Node did not answer. Showing the last read.");
  });

  it.each([
    ["loading", "Loading Sessions"],
    ["unavailable", "The Node must serve session.list."],
    ["denied", "Not allowed"],
    ["offline", "Node not answering"],
  ] as const)(
    "says why there is no list while it is %s, with no row",
    (status, words) => {
      const markup = listHtml({ status });
      expect(markup).toContain(words);
      expect(markup).not.toContain("<button");
    },
  );
});

const second = (): Session => ({
  ...runningSession(),
  id: "session_02",
  title: "Review the diff",
});

const rowsOf = (markup: string) => markup.split("<li>").slice(1);

describe("the tasks each row shows", () => {
  it("shows each Session the tasks it holds and says so for one that holds none", () => {
    const [first, other] = rowsOf(
      listHtml(
        ready([codingSession(), second()], {
          tasks: tasksRead([
            heldTask("task_a", SESSION),
            heldTask("task_b", SESSION, { state: "blocked" }),
          ]),
        }),
      ),
    );
    expect(first).toContain("2 tasks held");
    expect(first).toContain("Title of task_a");
    expect(first).toContain("Title of task_b");
    expect(first).not.toContain("No tasks held");
    expect(other).toContain("No tasks held");
    expect(other).not.toContain("Title of");
  });

  it("names three tasks of a Session that holds more and counts the rest", () => {
    const markup = listHtml(
      ready([codingSession()], {
        tasks: tasksRead(
          ["a", "b", "c", "d", "e"].map((name) =>
            heldTask(`task_${name}`, SESSION),
          ),
        ),
      }),
    );
    expect(markup).toContain("5 tasks held");
    expect(markup).toContain("Title of task_c");
    expect(markup).not.toContain("Title of task_d");
    expect(markup).toContain("+2 more");
  });

  it.each([
    ["unavailable", "Tasks: not on this Node yet"],
    ["denied", "Tasks unavailable"],
    ["offline", "Tasks unavailable"],
  ] as const)(
    "keeps every row and says on each that the task read was %s",
    (status, words) => {
      const rows = rowsOf(
        listHtml(ready([codingSession(), second()], { tasks: { status } })),
      );
      expect(rows).toEqual([
        expect.stringContaining("Fix the flaky test"),
        expect.stringContaining("Review the diff"),
      ]);
      expect(rows.filter((row) => row.includes(words))).toHaveLength(2);
      expect(rows.filter((row) => row.includes("No tasks held"))).toEqual([]);
    },
  );
});
