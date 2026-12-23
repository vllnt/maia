import { describe, expect, it } from "vitest";

import {
  boardTaskClaimParametersSchema,
  boardTaskCompleteParametersSchema,
  boardTaskCreateParametersSchema,
  boardTaskFailParametersSchema,
  boardTaskListParametersSchema,
  boardTaskRenewParametersSchema,
  boardTaskUpdateParametersSchema,
  DEFAULT_BOARD_LEASE_SECONDS,
  MAX_BOARD_LEASE_SECONDS,
  MIN_BOARD_LEASE_SECONDS,
} from "../index.js";

import { accepts, token } from "./testing/task-fixture.js";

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

  it("refuses a task text that is only whitespace, which no goal could take", () => {
    const input = {
      commandId: "command_01",
      path: "dev",
      text: "Fix the login.",
      workspaceId: "workspace_01",
    };
    const update = {
      commandId: "command_04",
      expectedRevision: "2",
      taskId: "task_01",
    };
    ["   ", "\n\n", "\t \n"].forEach((text) => {
      expect(accepts(boardTaskCreateParametersSchema, { ...input, text })).toBe(
        false,
      );
      expect(
        accepts(boardTaskUpdateParametersSchema, { ...update, text }),
      ).toBe(false);
    });
    expect(
      accepts(boardTaskCreateParametersSchema, { ...input, text: "  x  " }),
    ).toBe(true);
  });

  it("files a task into triage with a priority", () => {
    const input = {
      commandId: "command_01",
      path: "dev",
      priority: "high",
      text: "Fix the login.",
      triage: true,
      workspaceId: "workspace_01",
    };
    expect(boardTaskCreateParametersSchema.parse(input)).toEqual(input);
    [
      { ...input, triage: false },
      { ...input, priority: "highest" },
    ].forEach((value) => {
      expect(accepts(boardTaskCreateParametersSchema, value)).toBe(false);
    });
  });

  it("updates text, labels, path, priority or state at a revision, at least one", () => {
    const update = {
      commandId: "command_04",
      expectedRevision: "2",
      taskId: "task_01",
    };
    [
      { priority: "low" },
      { state: "accepted" },
      { state: "in_review" },
      { state: "claimed" },
      { labels: [], path: "dev/auth", text: "Fix it." },
    ].forEach((change) => {
      expect(
        accepts(boardTaskUpdateParametersSchema, { ...update, ...change }),
      ).toBe(true);
    });
    [
      update,
      { ...update, state: "ready" },
      { ...update, state: "completed" },
      { ...update, text: "" },
      { ...update, priority: "low", title: "New" },
      { ...update, assignee: "reviewer" },
      { commandId: "command_04", priority: "low", taskId: "task_01" },
    ].forEach((value) => {
      expect(accepts(boardTaskUpdateParametersSchema, value)).toBe(false);
    });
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
    ["triage", "in_review"].forEach((state) => {
      expect(
        accepts(boardTaskListParametersSchema, {
          state,
          workspaceId: "workspace_01",
        }),
      ).toBe(true);
    });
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
