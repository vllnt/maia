import type { Session } from "@maiaos/sdk";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { PROJECT, SESSION } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import {
  answerWith,
  type Script,
} from "../../../testing/scripted-transport.js";

import {
  followSessions,
  SessionListView,
  SESSIONS_LIMIT,
  SESSIONS_POLL_SECONDS,
  type SessionsSnapshot,
  type SessionsState,
} from "./list.js";
import {
  heldTask,
  heldTasksReply,
  tasksRead,
} from "./testing/held-task-fixtures.js";
import {
  codingSession,
  runningSession,
} from "./testing/transcript-fixtures.js";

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

const page = { items: [codingSession()], method: "session.list" };

const step = Effect.andThen(TestClock.adjust("100 millis"), Effect.yieldNow);

const wait = (seconds: number) =>
  Effect.forEach(Array.from({ length: seconds * 10 }), () => step, {
    discard: true,
  });

const follow = async (script: Script, seconds: number) => {
  const { client, request, requests } = scriptedReads(answerWith(script));
  const seen: SessionsState[] = [];
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forkScoped(
        followSessions({ client, request }, PROJECT, (state) => {
          seen.push(state);
        }),
      );
      yield* wait(seconds);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
  return {
    boardReads: requests.filter(({ method }) => method === "board.tasks.list"),
    requests: requests.filter(({ method }) => method === "session.list"),
    seen,
  };
};

const statuses = (seen: readonly SessionsState[]) =>
  seen.map(({ status }) => status);

const valueOf = (state: SessionsState | undefined): SessionsSnapshot => {
  if (state?.status !== "ready") throw new Error("Expected Sessions.");
  return state.value;
};

describe("the Sessions read", () => {
  it("reports loading, then the Sessions of the Project", async () => {
    const { requests, seen } = await follow(
      { "session.list": { result: page } },
      5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "session.list",
      parameters: { limit: SESSIONS_LIMIT, projectId: PROJECT },
    });
    expect(valueOf(seen[1]).truncated).toBe(false);
    expect(valueOf(seen[1]).items).toHaveLength(1);
    const more = await follow(
      { "session.list": { result: { ...page, nextCursor: "100" } } },
      5,
    );
    expect(valueOf(more.seen[1]).truncated).toBe(true);
  });

  it("reads again after each period and not before", async () => {
    const early = await follow(
      { "session.list": { result: page } },
      SESSIONS_POLL_SECONDS - 2,
    );
    expect(early.requests).toHaveLength(1);
    const later = await follow(
      { "session.list": { result: page } },
      SESSIONS_POLL_SECONDS * 2 + 5,
    );
    expect(later.requests).toHaveLength(3);
  });
});

describe("the Sessions read of a Node that fails", () => {
  it("asks a Node that lacks the read again only after the long wait", async () => {
    const { requests, seen } = await follow(
      { "session.list": { refusal: "unsupported_method" } },
      SESSIONS_POLL_SECONDS + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "unavailable"]);
    expect(requests).toHaveLength(1);
  });

  it("recovers from a silent Node at the normal pace", async () => {
    const { seen } = await follow(
      { "session.list": [{ silence: true }, { result: page }] },
      SESSIONS_POLL_SECONDS + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "offline", "ready"]);
  });

  it("keeps the last list as stale when one later read fails, and drops the notice once a read succeeds", async () => {
    const { seen } = await follow(
      {
        "session.list": [{ result: page }, { silence: true }, { result: page }],
      },
      SESSIONS_POLL_SECONDS * 2 + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready", "ready"]);
    expect(valueOf(seen[2]).stale).toBe("offline");
    expect(valueOf(seen[2]).items).toHaveLength(1);
    expect(valueOf(seen[3]).stale).toBeUndefined();
  });
});

const BOARD = "board.tasks.list";

const tasksOf = (state: SessionsState | undefined) => valueOf(state).tasks;

describe("the held tasks read of the Sessions poll", () => {
  it("reads the Project's held tasks once per poll, with the Sessions, and groups them by holder", async () => {
    const { boardReads, requests, seen } = await follow(
      {
        [BOARD]: heldTasksReply([
          heldTask("task_a", SESSION),
          heldTask("task_b", "session_02"),
          heldTask("task_c", SESSION),
        ]),
        "session.list": { result: page },
      },
      SESSIONS_POLL_SECONDS * 2 + 5,
    );
    expect(boardReads).toHaveLength(3);
    expect(requests).toHaveLength(3);
    expect(boardReads[0]).toMatchObject({
      parameters: { held: true, projectId: PROJECT },
    });
    expect(statuses(seen)).toEqual(["loading", "ready", "ready", "ready"]);
    const tasks = tasksOf(seen[1]);
    if (tasks.status !== "ready") throw new Error("Expected held tasks.");
    expect(tasks.value.byHolder.get(SESSION)?.map(({ id }) => id)).toEqual([
      "task_a",
      "task_c",
    ]);
    expect(tasks.value.byHolder.get("session_02")).toHaveLength(1);
  });

  it("holds the tasks of a Session that holds none as an absent holder", async () => {
    const { seen } = await follow(
      { [BOARD]: heldTasksReply([]), "session.list": { result: page } },
      5,
    );
    const tasks = tasksOf(seen[1]);
    if (tasks.status !== "ready") throw new Error("Expected held tasks.");
    expect(tasks.value.byHolder.size).toBe(0);
  });
});

describe("the held tasks read of the Sessions poll that fails", () => {
  it.each([
    [{ refusal: "unsupported_method" }, "unavailable"],
    [{ refusal: "role_denied" }, "denied"],
    [{ silence: true }, "offline"],
    [{ result: { items: [{ id: "task_a" }], method: BOARD } }, "offline"],
  ] as const)(
    "lists the Sessions anyway when the task read answers %j",
    async (answer, fault) => {
      const { seen } = await follow(
        { [BOARD]: answer, "session.list": { result: page } },
        5,
      );
      expect(statuses(seen)).toEqual(["loading", "ready"]);
      expect(valueOf(seen[1]).items).toHaveLength(1);
      expect(valueOf(seen[1]).stale).toBeUndefined();
      expect(tasksOf(seen[1])).toEqual({ status: fault });
    },
  );

  it("lists the Sessions of a Node that has no task read at all", async () => {
    const { seen } = await follow({ "session.list": { result: page } }, 5);
    expect(statuses(seen)).toEqual(["loading", "ready"]);
    expect(tasksOf(seen[1])).toEqual({ status: "unavailable" });
  });

  it("recovers the tasks at the next poll after a read that failed", async () => {
    const { seen } = await follow(
      {
        [BOARD]: [
          { silence: true },
          heldTasksReply([heldTask("task_a", SESSION)]),
        ],
        "session.list": { result: page },
      },
      SESSIONS_POLL_SECONDS + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready"]);
    expect(tasksOf(seen[1]).status).toBe("offline");
    expect(tasksOf(seen[2]).status).toBe("ready");
  });

  it("keeps the last Sessions with their tasks as stale when a later Sessions read fails", async () => {
    const { seen } = await follow(
      {
        [BOARD]: [
          heldTasksReply([heldTask("task_a", SESSION)]),
          { refusal: "unsupported_method" },
        ],
        "session.list": [{ result: page }, { silence: true }],
      },
      SESSIONS_POLL_SECONDS + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready"]);
    expect(valueOf(seen[2]).stale).toBe("offline");
    expect(tasksOf(seen[2])).toEqual(tasksOf(seen[1]));
    expect(tasksOf(seen[2]).status).toBe("ready");
  });

  it("reports the Sessions fault when the first Sessions read fails, whatever the task read says", async () => {
    const { seen } = await follow(
      {
        [BOARD]: heldTasksReply([]),
        "session.list": { refusal: "unsupported_method" },
      },
      5,
    );
    expect(statuses(seen)).toEqual(["loading", "unavailable"]);
  });
});

describe("the end of the Sessions read", () => {
  it("stops reading when it is interrupted", async () => {
    const { calls, client, request } = scriptedReads(
      answerWith({
        "board.tasks.list": heldTasksReply([]),
        "session.list": { result: page },
      }),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.forkScoped(
              followSessions({ client, request }, PROJECT, vi.fn()),
            );
            yield* wait(2);
          }),
        );
        yield* wait(SESSIONS_POLL_SECONDS * 3);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(calls.toSorted()).toEqual(["board.tasks.list", "session.list"]);
  });
});
