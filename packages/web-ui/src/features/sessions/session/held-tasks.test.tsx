import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { PROJECT, SESSION } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith, type Reply } from "../../../testing/scripted-transport.js";

import {
  heldBy,
  type HeldTasks,
  leaseExpired,
  readHeldTasks,
} from "./held-tasks.js";
import {
  heldTask,
  heldTasksReply,
  LEASE_ENDED,
  READ_AT,
  tasksRead,
} from "./testing/held-task-fixtures.js";

const read = async (reply: Reply, at = READ_AT) => {
  const { request, requests } = scriptedReads(
    answerWith({ "board.tasks.list": reply }),
  );
  const tasks = await Effect.runPromise(
    TestClock.setTime(at).pipe(
      Effect.andThen(readHeldTasks(request, PROJECT)),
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
  it("asks for the tasks Sessions hold in the Project, once, and stamps the host's time", async () => {
    const { requests, tasks } = await read(heldTasksReply([]));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "board.tasks.list",
      parameters: { held: true, projectId: PROJECT },
    });
    expect(readyOf(tasks).asOf).toBe(READ_AT);
  });

  it("groups the tasks by the Session that holds them, in the Node's order", async () => {
    const { tasks } = await read(
      heldTasksReply([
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

  it("decodes the id, title, state and lease of each task and ignores any other field", async () => {
    const task = { ...heldTask("task_a", SESSION), labels: ["extra"] };
    const { tasks } = await read(heldTasksReply([task]));
    expect(readyOf(tasks).byHolder.get(SESSION)).toEqual([
      heldTask("task_a", SESSION),
    ]);
  });
});

describe("the held tasks read that fails", () => {
  it.each([
    ["unsupported_method", "unavailable"],
    ["frame_invalid", "unavailable"],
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

  it.each([
    ["a state the board does not have", { state: "paused" }],
    ["a lease that is not an ISO time", { claim: { leaseExpiresAt: "soon" } }],
    [
      "a lease that is not a real time",
      { claim: { leaseExpiresAt: "2026-13-45T99:00:00Z" } },
    ],
    ["no lease", { claim: undefined }],
    ["no holder", { holderSessionId: undefined }],
  ])(
    "reports an answer with %s as a fault, never as a task",
    async (_name, change) => {
      const { tasks } = await read(
        heldTasksReply([{ ...heldTask("task_a", SESSION), ...change }]),
      );
      expect(tasks).toEqual({ status: "offline" });
    },
  );

  it("reports an answer that names another method as a fault", async () => {
    const { tasks } = await read({
      result: { items: [], method: "board.tasks.show" },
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
