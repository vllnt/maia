import { Duration, Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import {
  PROJECT,
  SESSION,
  STATUS_RESULT,
} from "../../../../testing/fixture-node.js";
import { scriptedReads } from "../../../../testing/scripted-reads.js";
import {
  answerWith,
  type Script,
} from "../../../../testing/scripted-transport.js";
import { TASKS_PAGE_SIZE } from "../held-tasks-view/index.js";
import { heldReply, heldTask } from "../testing/held-task-fixtures.js";
import {
  committed,
  fakeFeed,
  type Feed,
} from "../testing/node-change-fixtures.js";
import { codingSession } from "../testing/transcript-fixtures.js";

import {
  followSessions,
  SESSIONS_LIMIT,
  SESSIONS_POLL_SECONDS,
  type SessionsSnapshot,
  type SessionsState,
} from "./list.js";

const page = { items: [codingSession()], method: "session.list" };

const step = Effect.andThen(TestClock.adjust("100 millis"), Effect.yieldNow);

const wait = (seconds: number) =>
  Effect.forEach(Array.from({ length: seconds * 10 }), () => step, {
    discard: true,
  });

const BOARD = "board.task.list";

/**
 * Follows the Sessions over a scripted Node for `seconds` of test time; with
 * a feed, `during` runs beside the read, to push changes at set times.
 */
const follow = async (
  script: Script,
  seconds: number,
  feed?: { readonly during: Effect.Effect<void>; readonly feed: Feed },
) => {
  const { client, request, requests } = scriptedReads(
    answerWith({ "node.status": { result: STATUS_RESULT }, ...script }),
  );
  const host = {
    client,
    request,
    ...(feed === undefined ? {} : { changes: feed.feed.source }),
  };
  const seen: SessionsState[] = [];
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forkScoped(
        followSessions(host, PROJECT, (state) => {
          seen.push(state);
        }),
      );
      if (feed !== undefined) yield* Effect.forkScoped(feed.during);
      yield* wait(seconds);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
  return {
    boardReads: requests.filter(({ method }) => method === BOARD),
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

const tasksOf = (state: SessionsState | undefined) => valueOf(state).tasks;

describe("the held tasks read of the Sessions poll", () => {
  it("reads the Project's held tasks once per poll, with the Sessions, and groups them by holder", async () => {
    const { boardReads, requests, seen } = await follow(
      {
        [BOARD]: heldReply([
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
      parameters: { limit: TASKS_PAGE_SIZE, projectId: PROJECT },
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
      { [BOARD]: heldReply([]), "session.list": { result: page } },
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
        [BOARD]: [{ silence: true }, heldReply([heldTask("task_a", SESSION)])],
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
          heldReply([heldTask("task_a", SESSION)]),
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
        [BOARD]: heldReply([]),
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
        [BOARD]: heldReply([]),
        "session.list": { result: page },
      }),
    );
    const host = { client, request };
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.forkScoped(followSessions(host, PROJECT, vi.fn()));
            yield* wait(2);
          }),
        );
        yield* wait(SESSIONS_POLL_SECONDS * 3);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(calls.toSorted()).toEqual([BOARD, "session.list"]);
  });
});

/** Waits `millis` of test time: a step of a feed's script. */
const at = (millis: number) => Effect.sleep(Duration.millis(millis));

describe("the Sessions read that follows the Node's changes", () => {
  it("reads again within the settle of a Session change (CHANGE_SETTLE), long before the timer", async () => {
    const feed = fakeFeed();
    const { requests, seen } = await follow(
      { "session.list": { result: page } },
      4,
      {
        during: at(3000).pipe(Effect.andThen(feed.push(committed("session")))),
        feed,
      },
    );
    expect(feed.watched).toEqual([STATUS_RESULT.instanceId]);
    expect(requests).toHaveLength(2);
    expect(statuses(seen)).toEqual(["loading", "ready", "ready"]);
  });

  it("shows the renamed title the read after the change answers", async () => {
    const feed = fakeFeed();
    const renamed = { ...codingSession(), title: "Renamed from the CLI" };
    const { seen } = await follow(
      {
        "session.list": [
          { result: page },
          { result: { ...page, items: [renamed] } },
        ],
      },
      2,
      {
        during: at(1000).pipe(Effect.andThen(feed.push(committed("session")))),
        feed,
      },
    );
    expect(valueOf(seen.at(-1)).items[0]?.title).toBe("Renamed from the CLI");
  });

  it("reads once for a burst of changes inside the settle", async () => {
    const feed = fakeFeed();
    const { requests } = await follow({ "session.list": { result: page } }, 3, {
      during: at(1000).pipe(
        Effect.andThen(feed.push(committed("session"))),
        Effect.andThen(at(100)),
        Effect.andThen(feed.push(committed("board_task"))),
        Effect.andThen(at(100)),
        Effect.andThen(feed.push(committed("session"))),
      ),
      feed,
    });
    expect(requests).toHaveLength(2);
  });
});

describe("the Sessions read that follows the Node's changes, by kind of change", () => {
  it("reads again on a board task change and on a resync", async () => {
    const feed = fakeFeed();
    const { boardReads, requests } = await follow(
      { [BOARD]: heldReply([]), "session.list": { result: page } },
      5,
      {
        during: at(1000).pipe(
          Effect.andThen(feed.push(committed("board_task"))),
          Effect.andThen(at(2000)),
          Effect.andThen(feed.push({ kind: "resync" })),
        ),
        feed,
      },
    );
    expect(requests).toHaveLength(3);
    expect(boardReads).toHaveLength(3);
  });

  it("does not read again for a change of records the list does not show", async () => {
    const feed = fakeFeed();
    const { requests } = await follow({ "session.list": { result: page } }, 5, {
      during: at(1000).pipe(
        Effect.andThen(feed.push(committed("routine", "approval"))),
      ),
      feed,
    });
    expect(requests).toHaveLength(1);
  });

  it("still reads on the timer when no change comes", async () => {
    const feed = fakeFeed();
    const { requests } = await follow(
      { "session.list": { result: page } },
      SESSIONS_POLL_SECONDS + 1,
      { during: Effect.void, feed },
    );
    expect(requests).toHaveLength(2);
  });
});
