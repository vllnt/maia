import { describe, expect, it } from "vitest";

import {
  BOARD_TASK_AGGREGATE_TYPE,
  boardActorSchema,
  boardHeldTaskSchema,
  boardTaskClaimParametersSchema,
  boardTaskClaimResultSchema,
  boardTaskCompleteParametersSchema,
  boardTaskCreateParametersSchema,
  boardTaskCreateResultSchema,
  boardTaskFailParametersSchema,
  boardTaskListParametersSchema,
  boardTaskListResultSchema,
  boardTaskRenewParametersSchema,
  boardTaskSchema,
  boardTaskShowParametersSchema,
  boardTaskShowResultSchema,
  boardTaskSummarySchema,
  DEFAULT_BOARD_LEASE_SECONDS,
  MAX_BOARD_LEASE_SECONDS,
  MAX_BOARD_TASK_TITLE_LENGTH,
  MAX_BOARD_THREAD_MESSAGES,
  MIN_BOARD_LEASE_SECONDS,
} from "./contract.js";

const at = "2026-11-23T10:00:00.000Z";
const later = "2026-11-23T10:05:00.000Z";
const person = { id: "actor_local_user", kind: "person" } as const;
const token = "c".repeat(43);
const task = {
  createdAt: at,
  id: "task_01",
  labels: [{ key: "area", value: "auth" }],
  ownedBy: "board",
  path: "dev",
  revision: "1",
  schemaVersion: "maia.board/v1",
  state: "ready",
  text: "Fix the login.\nDetails follow.",
  title: "Fix the login.",
  updatedAt: at,
  workspaceId: "workspace_01",
} as const;
const claim = {
  claimant: {
    agent: "reviewer",
    kind: "session",
    sessionId: "session_01",
    via: person,
  },
  claimedAt: at,
  leaseExpiresAt: later,
} as const;
const claimed = { ...task, claim, revision: "2", state: "claimed" } as const;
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

const accepts = (
  schema: {
    readonly safeParse: (value: unknown) => { readonly success: boolean };
  },
  value: unknown,
): boolean => schema.safeParse(value).success;

describe("board task records", () => {
  it("reads a ready task, a claimed one and a summary", () => {
    expect(boardTaskSchema.parse(task)).toEqual(task);
    expect(boardTaskSchema.parse(claimed)).toEqual(claimed);
    const { text: _text, ...summary } = task;
    expect(boardTaskSummarySchema.parse(summary)).toEqual(summary);
  });

  it("holds a claim exactly on a claimed board task, never on a ledger task", () => {
    expect(accepts(boardTaskSchema, { ...task, claim })).toBe(false);
    expect(accepts(boardTaskSchema, { ...claimed, claim: undefined })).toBe(
      false,
    );
    expect(
      accepts(boardTaskSchema, {
        ...task,
        ownedBy: "run-ledger",
        state: "claimed",
      }),
    ).toBe(true);
    expect(
      accepts(boardTaskSchema, { ...claimed, ownedBy: "run-ledger" }),
    ).toBe(false);
  });

  it("keeps a result on a completed task and a reason on a failed one", () => {
    expect(
      accepts(boardTaskSchema, {
        ...task,
        result: "Done.",
        state: "completed",
      }),
    ).toBe(true);
    expect(accepts(boardTaskSchema, { ...task, result: "Done." })).toBe(false);
    expect(
      accepts(boardTaskSchema, { ...task, reason: "Broke.", state: "failed" }),
    ).toBe(true);
    expect(
      accepts(boardTaskSchema, {
        ...task,
        reason: "Broke.",
        state: "completed",
      }),
    ).toBe(false);
  });

  it("names an agent acting for a principal with or without its Session", () => {
    expect(accepts(boardActorSchema, claim.claimant)).toBe(true);
    const { sessionId: _sessionId, ...named } = claim.claimant;
    expect(accepts(boardActorSchema, named)).toBe(true);
  });
});

describe("board task requests", () => {
  it("creates a task with optional labels and an optional agent", () => {
    const input = {
      as: "planner",
      commandId: "command_01",
      path: "dev",
      text: "Fix the login.",
      workspaceId: "workspace_01",
    };
    expect(boardTaskCreateParametersSchema.parse(input)).toEqual(input);
    expect(
      accepts(boardTaskCreateParametersSchema, { ...input, as: "Planner" }),
    ).toBe(false);
    expect(
      accepts(boardTaskCreateParametersSchema, { ...input, text: "" }),
    ).toBe(false);
  });

  it("claims one task at its revision, or the oldest ready one under a path, never both", () => {
    const byId = {
      commandId: "command_01",
      expectedRevision: "1",
      taskId: "task_01",
    };
    const ready = {
      commandId: "command_01",
      labels: [{ key: "area", value: "auth" }],
      path: "security/triage",
      workspaceId: "workspace_01",
    };
    expect(boardTaskClaimParametersSchema.parse(byId)).toEqual(byId);
    expect(boardTaskClaimParametersSchema.parse(ready)).toEqual(ready);
    [
      { ...byId, path: "dev" },
      { ...byId, workspaceId: "workspace_01" },
      { commandId: "command_01", taskId: "task_01" },
      { ...ready, expectedRevision: "1" },
      { commandId: "command_01", path: "dev" },
      { commandId: "command_01" },
    ].forEach((value) => {
      expect(accepts(boardTaskClaimParametersSchema, value)).toBe(false);
    });
  });

  it("refuses a Session id a client names: only the Node sets the claimant", () => {
    expect(
      accepts(boardTaskClaimParametersSchema, {
        commandId: "command_01",
        expectedRevision: "1",
        sessionId: "session_01",
        taskId: "task_01",
      }),
    ).toBe(false);
  });

  it("bounds the lease from 30 seconds to an hour, 5 minutes by default", () => {
    expect([
      DEFAULT_BOARD_LEASE_SECONDS,
      MIN_BOARD_LEASE_SECONDS,
      MAX_BOARD_LEASE_SECONDS,
    ]).toEqual([300, 30, 3600]);
    const renew = {
      claimToken: token,
      commandId: "command_02",
      expectedRevision: "2",
      taskId: "task_01",
    };
    [30, 3600].forEach((leaseSeconds) => {
      expect(
        accepts(boardTaskRenewParametersSchema, { ...renew, leaseSeconds }),
      ).toBe(true);
    });
    [29, 3601, 60.5].forEach((leaseSeconds) => {
      expect(
        accepts(boardTaskRenewParametersSchema, { ...renew, leaseSeconds }),
      ).toBe(false);
    });
    expect(
      accepts(boardTaskRenewParametersSchema, { ...renew, claimToken: "x" }),
    ).toBe(false);
  });

  it("settles with the claim token, and a failure names its reason", () => {
    const settle = {
      claimToken: token,
      commandId: "command_03",
      expectedRevision: "2",
      taskId: "task_01",
    };
    expect(accepts(boardTaskCompleteParametersSchema, settle)).toBe(true);
    expect(
      accepts(boardTaskCompleteParametersSchema, {
        ...settle,
        result: "Done.",
      }),
    ).toBe(true);
    expect(accepts(boardTaskFailParametersSchema, settle)).toBe(false);
    expect(
      accepts(boardTaskFailParametersSchema, { ...settle, reason: "Broke." }),
    ).toBe(true);
    const { claimToken: _claimToken, ...untokened } = settle;
    expect(accepts(boardTaskCompleteParametersSchema, untokened)).toBe(false);
  });

  it("lists by path, state and labels within the page bound", () => {
    expect(
      accepts(boardTaskListParametersSchema, {
        labels: [{ key: "area", value: "auth" }],
        limit: 100,
        path: "dev",
        state: "ready",
        workspaceId: "workspace_01",
      }),
    ).toBe(true);
    expect(
      accepts(boardTaskListParametersSchema, {
        limit: 101,
        workspaceId: "workspace_01",
      }),
    ).toBe(false);
    expect(
      accepts(boardTaskListParametersSchema, {
        state: "active",
        workspaceId: "workspace_01",
      }),
    ).toBe(false);
  });

  it("lists the tasks a Session or a Project's Sessions hold, or a Project's Workspaces keep, alone or together", () => {
    [
      { sessionId: "session_01" },
      { projectId: "project_01" },
      { inProjectId: "project_01" },
      { inProjectId: "project_01", state: "ready" },
      { projectId: "project_01", sessionId: "session_01" },
      { projectId: "project_01", workspaceId: "workspace_01" },
    ].forEach((filter) => {
      expect(accepts(boardTaskListParametersSchema, filter)).toBe(true);
    });
    [
      {},
      { path: "dev" },
      { sessionId: "" },
      { projectId: "p".repeat(129) },
      { inProjectId: "" },
      { sessionId: "session_01", sessionIds: ["session_02"] },
    ].forEach((filter) => {
      expect(accepts(boardTaskListParametersSchema, filter)).toBe(false);
    });
  });
});

describe("board held tasks", () => {
  const held = {
    claimedAt: at,
    id: "task_01",
    leaseExpiresAt: later,
    state: "claimed",
    title: "Fix the login.",
  } as const;

  it("names a live claim by id, title, state and lease, and nothing else", () => {
    expect(boardHeldTaskSchema.parse(held)).toEqual(held);
    [
      { ...held, state: "ready" },
      { ...held, title: "" },
      { ...held, title: "t".repeat(MAX_BOARD_TASK_TITLE_LENGTH + 1) },
      { ...held, claimToken: token },
      { ...held, leaseExpiresAt: undefined },
    ].forEach((value) => {
      expect(accepts(boardHeldTaskSchema, value)).toBe(false);
    });
  });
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
    const page = { method: "board.task.show", replyCount: 0, task } as const;
    expect(
      accepts(boardTaskShowResultSchema, { ...page, messages: [root] }),
    ).toBe(true);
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
    const page = { method: "board.task.show", replyCount: 120, task } as const;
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
