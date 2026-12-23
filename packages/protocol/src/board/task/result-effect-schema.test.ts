import { describe, expect, it } from "vitest";

import {
  BOARD_TASK_AGGREGATE_TYPE,
  boardTaskClaimResultSchema,
  boardTaskCreateResultSchema,
  boardTaskListResultSchema,
  boardTaskShowParametersSchema,
  boardTaskShowResultSchema,
  boardTaskUpdateResultSchema,
  MAX_BOARD_THREAD_MESSAGES,
} from "../index.js";

import { accepts, at, claimed, task, token } from "./testing/task-fixture.js";

const receipt = (method: string, revision: string, commandId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "4",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "task_01", type: BOARD_TASK_AGGREGATE_TYPE },
  updatedAt: at,
});

describe("board task results", () => {
  it("binds a creation to its receipt at revision 1", () => {
    const created = {
      commandId: "command_01",
      delivery: "new",
      method: "board.task.create",
      receipt: receipt("board.task.create", "1", "command_01"),
      task,
    };
    expect(boardTaskCreateResultSchema.parse(created)).toEqual(created);
    expect(
      accepts(boardTaskCreateResultSchema, {
        ...created,
        receipt: receipt("board.task.create", "2", "command_01"),
      }),
    ).toBe(false);
  });

  it("returns a claim with its token and lease", () => {
    const result = {
      claimToken: token,
      commandId: "command_02",
      delivery: "new",
      method: "board.task.claim",
      receipt: receipt("board.task.claim", "2", "command_02"),
      task: claimed,
    };
    expect(boardTaskClaimResultSchema.parse(result)).toEqual(result);
    const { claimToken: _claimToken, ...withoutToken } = result;
    expect(accepts(boardTaskClaimResultSchema, withoutToken)).toBe(false);
  });

  it("binds an update to its receipt at the task's new revision", () => {
    const updated = {
      commandId: "command_04",
      delivery: "new",
      method: "board.task.update",
      receipt: receipt("board.task.update", "3", "command_04"),
      task: { ...claimed, revision: "3", state: "in_review" },
    };
    expect(boardTaskUpdateResultSchema.parse(updated)).toEqual(updated);
    expect(
      accepts(boardTaskUpdateResultSchema, {
        ...updated,
        receipt: receipt("board.task.update", "2", "command_04"),
      }),
    ).toBe(false);
  });

  it("lists a Project's tasks across its Workspaces and shows the thread's own messages", () => {
    const { text, ...summary } = task;
    expect(
      accepts(boardTaskListResultSchema, {
        items: [summary, { ...summary, workspaceId: "workspace_02" }],
        method: "board.task.list",
      }),
    ).toBe(true);
    expect(
      accepts(boardTaskListResultSchema, {
        items: [],
        method: "board.task.list",
        nextCursor: "4",
      }),
    ).toBe(false);
    const root = {
      createdAt: at,
      id: "task_01",
      labels: task.labels,
      links: [],
      schemaVersion: "maia.board/v1",
      text,
      threadId: "task_01",
    };
    const page = {
      activity: [],
      method: "board.task.show",
      replyCount: 0,
      task,
    } as const;
    expect(
      accepts(boardTaskShowResultSchema, { ...page, messages: [root] }),
    ).toBe(true);
    const { activity: _activity, ...withoutActivity } = page;
    expect(
      accepts(boardTaskShowResultSchema, {
        ...withoutActivity,
        messages: [root],
      }),
    ).toBe(false);
    expect(
      accepts(boardTaskShowResultSchema, {
        ...page,
        messages: [{ ...root, threadId: "task_02" }],
      }),
    ).toBe(false);
  });

  it("pages a task's thread as a thread's, with the reply count and the next cursor", () => {
    expect(
      accepts(boardTaskShowParametersSchema, {
        afterCursor: "3",
        limit: MAX_BOARD_THREAD_MESSAGES,
        taskId: "task_01",
      }),
    ).toBe(true);
    [0, MAX_BOARD_THREAD_MESSAGES + 1, 1.5].forEach((limit) => {
      expect(
        accepts(boardTaskShowParametersSchema, { limit, taskId: "task_01" }),
      ).toBe(false);
    });
    const message = {
      createdAt: at,
      id: "message_02",
      labels: [],
      links: [],
      schemaVersion: "maia.board/v1",
      text: "Noted.",
      threadId: "task_01",
    };
    const page = {
      activity: [],
      method: "board.task.show",
      replyCount: 120,
      task,
    } as const;
    // A later page has no root, and says where the next one starts.
    expect(
      accepts(boardTaskShowResultSchema, {
        ...page,
        messages: [message],
        nextCursor: "9",
      }),
    ).toBe(true);
    // A cursor follows at least one message.
    expect(
      accepts(boardTaskShowResultSchema, {
        ...page,
        messages: [],
        nextCursor: "9",
      }),
    ).toBe(false);
    // The reply count is always there, and a page holds at most the bound.
    expect(
      accepts(boardTaskShowResultSchema, {
        activity: [],
        messages: [message],
        method: "board.task.show",
        task,
      }),
    ).toBe(false);
    expect(
      accepts(boardTaskShowResultSchema, {
        ...page,
        messages: Array.from(
          { length: MAX_BOARD_THREAD_MESSAGES + 1 },
          () => message,
        ),
      }),
    ).toBe(false);
  });
});
