import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { PROJECT, SESSION } from "../../../../testing/fixture-node.js";
import { scriptedReads } from "../../../../testing/scripted-reads.js";
import {
  answerWith,
  type Reply,
} from "../../../../testing/scripted-transport.js";
import {
  boardTask,
  heldReply,
  heldTask,
  heldTasksReply,
  LEASE_ENDED,
  READ_AT,
  tasksRead,
} from "../testing/held-task-fixtures.js";

import {
  heldBy,
  type HeldTasks,
  leaseExpired,
  readHeldTasks,
  TASKS_PAGE_SIZE,
} from "./held-tasks.js";

const METHOD = "board.task.list";

const read = async (reply: readonly Reply[] | Reply, at = READ_AT) => {
  const { client, requests } = scriptedReads(answerWith({ [METHOD]: reply }));
  const tasks = await Effect.runPromise(
    TestClock.setTime(at).pipe(
      Effect.andThen(readHeldTasks(client, PROJECT)),
      Effect.provide(TestClock.layer()),
    ),
  );
  return { requests, tasks };
};

const readyOf = (tasks: HeldTasks) => {
  if (tasks.status !== "ready") throw new Error("Expected held tasks.");
  return tasks.value;
};

describe("the held tasks read", () => {
  it("sends the request the SDK's typed board read sends, which the protocol registry accepts", async () => {
    const { requests } = await read(heldReply([]));
    const typed = scriptedReads(answerWith({ [METHOD]: heldReply([]) }));
    await typed.client.listBoardTasks(
      { limit: TASKS_PAGE_SIZE, projectId: PROJECT },
      { messageId: "request_typed" },
    );
    expect(requests).toHaveLength(1);
    expect(
      requests.map(({ method, parameters }) => ({ method, parameters })),
    ).toEqual(
      typed.requests.map(({ method, parameters }) => ({ method, parameters })),
    );
    expect(requests[0]).toMatchObject({
      method: METHOD,
      parameters: { limit: TASKS_PAGE_SIZE, projectId: PROJECT },
    });
  });

  it("stamps the host's time of the read", async () => {
    const { tasks } = await read(heldReply([]));
    expect(readyOf(tasks).asOf).toBe(READ_AT);
  });

  it("groups the tasks by the Session whose claim holds them, in the Node's order", async () => {
    const { tasks } = await read(
      heldReply([
        heldTask("task_a", SESSION),
        heldTask("task_b", "session_02"),
        heldTask("task_c", SESSION),
      ]),
    );
    const { byHolder } = readyOf(tasks);
    expect([...byHolder.keys()]).toEqual([SESSION, "session_02"]);
    expect(byHolder.get(SESSION)?.map(({ id }) => id)).toEqual([
      "task_a",
      "task_c",
    ]);
    expect(byHolder.get("session_02")?.map(({ id }) => id)).toEqual(["task_b"]);
  });

  it("keeps the id, title, state, holder and lease of each task", async () => {
    const { tasks } = await read(heldReply([heldTask("task_a", SESSION)]));
    expect(readyOf(tasks).byHolder.get(SESSION)).toEqual([
      heldTask("task_a", SESSION),
    ]);
  });

  it("reads every page the Node holds, from the cursor of the page before", async () => {
    const { requests, tasks } = await read([
      heldReply([heldTask("task_a", SESSION)], "7"),
      heldReply([heldTask("task_b", SESSION)]),
    ]);
    expect(requests.map(({ parameters }) => parameters)).toEqual([
      { limit: TASKS_PAGE_SIZE, projectId: PROJECT },
      { afterCursor: "7", limit: TASKS_PAGE_SIZE, projectId: PROJECT },
    ]);
    expect(
      readyOf(tasks)
        .byHolder.get(SESSION)
        ?.map(({ id }) => id),
    ).toEqual(["task_a", "task_b"]);
  });
});

describe("the held tasks read that fails", () => {
  it.each([
    ["unsupported_method", "unavailable"],
    ["frame_invalid", "offline"],
    ["role_denied", "denied"],
    ["internal_error", "offline"],
  ] as const)(
    "reports a Node that refuses it as %s as %s",
    async (code, fault) => {
      const { tasks } = await read({ refusal: code });
      expect(tasks).toEqual({ status: fault });
    },
  );

  it("reports a Node that does not answer as offline", async () => {
    const { tasks } = await read({ silence: true });
    expect(tasks).toEqual({ status: "offline" });
  });

  const task = boardTask(heldTask("task_a", SESSION));
  it.each([
    ["a state the board does not have", { ...task, state: "paused" }],
    [
      "a lease that is not a real time",
      {
        ...task,
        claim: { ...task.claim, leaseExpiresAt: "2026-13-45T99:00:00Z" },
      },
    ],
    ["a claimed task with no claim", { ...task, claim: undefined }],
    [
      "a claim no Session made",
      {
        ...task,
        claim: {
          ...task.claim,
          claimant: { id: "person_owner", kind: "person" },
        },
      },
    ],
  ])(
    "reports an answer with %s as a fault, never as a task",
    async (_name, item) => {
      const { tasks } = await read(heldTasksReply([item]));
      expect(tasks).toEqual({ status: "offline" });
    },
  );

  it("reports an answer that names another method as a fault", async () => {
    const { tasks } = await read({
      result: { items: [], method: "board.task.show" },
    });
    expect(tasks).toEqual({ status: "offline" });
  });
});

describe("the tasks of one Session", () => {
  it("lists those the Session holds and none for a Session no task names", () => {
    const tasks = tasksRead([
      heldTask("task_a", SESSION),
      heldTask("task_b", "session_02"),
    ]);
    expect(heldBy(tasks, SESSION)).toMatchObject({
      items: [{ id: "task_a" }],
      status: "ready",
    });
    expect(heldBy(tasks, "session_03")).toEqual({
      asOf: READ_AT,
      items: [],
      status: "ready",
    });
  });

  it("carries the fault of the read to every Session", () => {
    expect(heldBy({ status: "unavailable" }, SESSION)).toEqual({
      status: "unavailable",
    });
  });

  it("calls a lease expired once the host's time reaches its end, and not before", () => {
    const task = heldTask("task_a", SESSION, {
      claim: { leaseExpiresAt: LEASE_ENDED },
    });
    const end = Date.parse(LEASE_ENDED);
    expect(leaseExpired(task, end - 1)).toBe(false);
    expect(leaseExpired(task, end)).toBe(true);
    expect(leaseExpired(task, READ_AT)).toBe(true);
    expect(leaseExpired(heldTask("task_b", SESSION), READ_AT)).toBe(false);
  });
});
