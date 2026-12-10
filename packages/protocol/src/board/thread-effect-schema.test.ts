import { describe, expect, it } from "vitest";

import {
  BOARD_THREAD_AGGREGATE_TYPE,
  boardMessagePostParametersSchema,
  boardMessagePostResultSchema,
  boardMessageReplyParametersSchema,
  boardMessageReplyResultSchema,
  boardPathReadParametersSchema,
  boardPathReadResultSchema,
  boardThreadShowParametersSchema,
  boardThreadShowResultSchema,
  boardThreadSummarySchema,
  MAX_BOARD_TASK_TITLE_LENGTH,
  MAX_BOARD_THREAD_MESSAGES,
  MAX_BOARD_THREAD_PAGE_SIZE,
} from "./contract.js";

const at = "2026-11-23T10:00:00.000Z";
const later = "2026-11-23T10:05:00.000Z";
const person = { id: "actor_local_user", kind: "person" } as const;
const agent = {
  agent: "reviewer",
  kind: "session",
  sessionId: "session_01",
  via: person,
} as const;
const summary = {
  author: agent,
  createdAt: at,
  excerpt: "Plan the release.",
  id: "thread_01",
  lastActivityAt: later,
  path: "dev",
  replyCount: 1,
  schemaVersion: "maia.board/v1",
  workspaceId: "workspace_01",
} as const;
const root = {
  author: agent,
  createdAt: at,
  id: "thread_01",
  labels: [],
  links: [],
  schemaVersion: "maia.board/v1",
  text: "Plan the release.",
  threadId: "thread_01",
} as const;
const reply = {
  ...root,
  createdAt: later,
  id: "message_02",
  text: "Ship on Friday.",
} as const;
const receipt = (method: string, target = "thread_01") => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "4",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: BOARD_THREAD_AGGREGATE_TYPE },
  updatedAt: at,
});
const posted = {
  commandId: "command_01",
  delivery: "new",
  message: root,
  method: "board.message.post",
  receipt: receipt("board.message.post"),
  thread: {
    boardId: "board_01",
    createdAt: at,
    id: "thread_01",
    path: "dev",
    schemaVersion: "maia.board/v1",
  },
} as const;
const replied = {
  commandId: "command_01",
  delivery: "new",
  message: reply,
  method: "board.message.reply",
  receipt: receipt("board.message.reply"),
} as const;
const shown = {
  actor: person,
  messages: [root, reply],
  method: "board.thread.show",
  thread: summary,
} as const;

const accepts = (
  schema: {
    readonly safeParse: (value: unknown) => { readonly success: boolean };
  },
  value: unknown,
): boolean => schema.safeParse(value).success;

describe("board message requests", () => {
  it("posts under a path with optional labels and an optional agent", () => {
    const input = {
      as: "planner",
      commandId: "command_01",
      labels: [{ key: "area", value: "release" }],
      path: "dev/release",
      text: "Plan the release.",
      workspaceId: "workspace_01",
    };
    expect(boardMessagePostParametersSchema.parse(input)).toEqual(input);
    expect(
      accepts(boardMessagePostParametersSchema, { ...input, path: "Dev" }),
    ).toBe(false);
    expect(
      accepts(boardMessagePostParametersSchema, { ...input, text: "" }),
    ).toBe(false);
    expect(
      accepts(boardMessagePostParametersSchema, {
        ...input,
        sessionId: "session_99",
      }),
    ).toBe(false);
  });

  it("replies to a thread by its id, and needs a command id", () => {
    const input = {
      commandId: "command_02",
      text: "Ship on Friday.",
      threadId: "thread_01",
    };
    expect(boardMessageReplyParametersSchema.parse(input)).toEqual(input);
    const { threadId: _threadId, ...withoutThread } = input;
    expect(accepts(boardMessageReplyParametersSchema, withoutThread)).toBe(
      false,
    );
    const { commandId: _commandId, ...withoutCommand } = input;
    expect(accepts(boardMessageReplyParametersSchema, withoutCommand)).toBe(
      false,
    );
  });

  it("reads a path with a bounded page and shows a thread with a bounded page", () => {
    const read = { path: "dev", workspaceId: "workspace_01" };
    expect(boardPathReadParametersSchema.parse(read)).toEqual(read);
    expect(
      accepts(boardPathReadParametersSchema, {
        ...read,
        limit: MAX_BOARD_THREAD_PAGE_SIZE,
      }),
    ).toBe(true);
    expect(
      accepts(boardPathReadParametersSchema, {
        ...read,
        limit: MAX_BOARD_THREAD_PAGE_SIZE + 1,
      }),
    ).toBe(false);
    expect(accepts(boardPathReadParametersSchema, { ...read, limit: 0 })).toBe(
      false,
    );
    expect(
      accepts(boardPathReadParametersSchema, { workspaceId: "workspace_01" }),
    ).toBe(false);
    const show = { threadId: "thread_01" };
    expect(boardThreadShowParametersSchema.parse(show)).toEqual(show);
    expect(
      accepts(boardThreadShowParametersSchema, {
        ...show,
        limit: MAX_BOARD_THREAD_MESSAGES + 1,
      }),
    ).toBe(false);
  });

  it("accepts an agent name on a read and refuses a malformed one", () => {
    expect(
      accepts(boardPathReadParametersSchema, {
        as: "reviewer",
        path: "dev",
        workspaceId: "workspace_01",
      }),
    ).toBe(true);
    expect(
      accepts(boardThreadShowParametersSchema, {
        as: "Reviewer",
        threadId: "thread_01",
      }),
    ).toBe(false);
    expect(
      accepts(boardThreadShowParametersSchema, {
        as: "reviewer",
        threadId: "thread_01",
      }),
    ).toBe(true);
  });
});

describe("board thread summaries", () => {
  it("reads a thread with and without a state", () => {
    expect(boardThreadSummarySchema.parse(summary)).toEqual(summary);
    const withState = { ...summary, state: "ready" };
    expect(boardThreadSummarySchema.parse(withState)).toEqual(withState);
  });

  it("bounds the excerpt and refuses a negative reply count", () => {
    expect(
      accepts(boardThreadSummarySchema, {
        ...summary,
        excerpt: "x".repeat(MAX_BOARD_TASK_TITLE_LENGTH),
      }),
    ).toBe(true);
    expect(
      accepts(boardThreadSummarySchema, {
        ...summary,
        excerpt: "x".repeat(MAX_BOARD_TASK_TITLE_LENGTH + 1),
      }),
    ).toBe(false);
    expect(accepts(boardThreadSummarySchema, { ...summary, excerpt: "" })).toBe(
      false,
    );
    expect(
      accepts(boardThreadSummarySchema, { ...summary, replyCount: -1 }),
    ).toBe(false);
  });
});

describe("board message results", () => {
  it("binds a post to its receipt, its root message and its thread", () => {
    expect(boardMessagePostResultSchema.parse(posted)).toEqual(posted);
    expect(
      accepts(boardMessagePostResultSchema, {
        ...posted,
        receipt: receipt("board.message.reply"),
      }),
    ).toBe(false);
    expect(
      accepts(boardMessagePostResultSchema, {
        ...posted,
        receipt: receipt("board.message.post", "thread_02"),
      }),
    ).toBe(false);
    expect(
      accepts(boardMessagePostResultSchema, {
        ...posted,
        receipt: {
          ...posted.receipt,
          target: { id: "thread_01", type: "board_task" },
        },
      }),
    ).toBe(false);
    expect(
      accepts(boardMessagePostResultSchema, { ...posted, message: reply }),
    ).toBe(false);
    expect(
      accepts(boardMessagePostResultSchema, {
        ...posted,
        thread: { ...posted.thread, id: "thread_02" },
      }),
    ).toBe(false);
    expect(
      accepts(boardMessagePostResultSchema, {
        ...posted,
        commandId: "command_02",
      }),
    ).toBe(false);
  });

  it("binds a reply to its receipt and keeps the root out of it", () => {
    expect(boardMessageReplyResultSchema.parse(replied)).toEqual(replied);
    expect(
      accepts(boardMessageReplyResultSchema, { ...replied, message: root }),
    ).toBe(false);
    expect(
      accepts(boardMessageReplyResultSchema, {
        ...replied,
        receipt: receipt("board.message.reply", "thread_02"),
      }),
    ).toBe(false);
    expect(
      accepts(boardMessageReplyResultSchema, {
        ...replied,
        receipt: receipt("board.message.post"),
      }),
    ).toBe(false);
  });
});

describe("board read results", () => {
  const page = { actor: person, items: [summary], method: "board.path.read" };

  it("reads a page of one Workspace and names a cursor only after items", () => {
    expect(boardPathReadResultSchema.parse(page)).toEqual(page);
    expect(
      accepts(boardPathReadResultSchema, { ...page, nextCursor: "12" }),
    ).toBe(true);
    expect(
      accepts(boardPathReadResultSchema, {
        ...page,
        items: [],
        nextCursor: "12",
      }),
    ).toBe(false);
    expect(
      accepts(boardPathReadResultSchema, {
        ...page,
        items: [summary, { ...summary, id: "thread_02", workspaceId: "other" }],
      }),
    ).toBe(false);
  });

  it("names the actor the read ran as", () => {
    const { actor: _actor, ...withoutActor } = page;
    expect(accepts(boardPathReadResultSchema, withoutActor)).toBe(false);
    expect(accepts(boardPathReadResultSchema, { ...page, actor: agent })).toBe(
      true,
    );
  });

  it("shows a thread's messages, and its task exactly when it has a state", () => {
    expect(boardThreadShowResultSchema.parse(shown)).toEqual(shown);
    const task = {
      createdAt: at,
      id: "thread_01",
      labels: [],
      ownedBy: "board",
      path: "dev",
      priority: "normal",
      revision: "1",
      schemaVersion: "maia.board/v1",
      state: "ready",
      title: "Plan the release.",
      updatedAt: at,
      workspaceId: "workspace_01",
    } as const;
    const asTask = {
      ...shown,
      task,
      thread: { ...summary, state: "ready" },
    };
    expect(boardThreadShowResultSchema.parse(asTask)).toEqual(asTask);
    expect(
      accepts(boardThreadShowResultSchema, {
        ...shown,
        thread: { ...summary, state: "ready" },
      }),
    ).toBe(false);
    expect(accepts(boardThreadShowResultSchema, { ...shown, task })).toBe(
      false,
    );
    expect(
      accepts(boardThreadShowResultSchema, {
        ...asTask,
        task: { ...task, state: "completed" },
      }),
    ).toBe(false);
    expect(
      accepts(boardThreadShowResultSchema, {
        ...asTask,
        task: { ...task, id: "thread_02" },
      }),
    ).toBe(false);
  });

  it("refuses a message of another thread and a cursor on an empty page", () => {
    expect(
      accepts(boardThreadShowResultSchema, {
        ...shown,
        messages: [root, { ...reply, threadId: "thread_02" }],
      }),
    ).toBe(false);
    expect(
      accepts(boardThreadShowResultSchema, {
        ...shown,
        messages: [],
        nextCursor: "3",
      }),
    ).toBe(false);
    expect(
      accepts(boardThreadShowResultSchema, { ...shown, messages: [] }),
    ).toBe(true);
  });
});
