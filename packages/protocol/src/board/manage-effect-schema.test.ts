import { describe, expect, it } from "vitest";

import {
  BOARD_TASK_AGGREGATE_TYPE,
  boardTaskAssignParametersSchema,
  boardTaskAssignResultSchema,
  boardTaskNeedsReplaceParametersSchema,
  boardTaskNeedsReplaceResultSchema,
  boardTaskPromoteParametersSchema,
  boardTaskPromoteResultSchema,
} from "./contract.js";

const at = "2026-11-23T10:00:00.000Z";
const AGENT = `agent_${"b".repeat(32)}`;
const task = {
  assignee: AGENT,
  createdAt: at,
  id: "thread_01",
  labels: [],
  ownedBy: "board",
  path: "dev",
  priority: "normal",
  revision: "1",
  schemaVersion: "maia.board/v1",
  state: "ready",
  text: "Plan the release.",
  title: "Plan the release.",
  updatedAt: at,
  workspaceId: "workspace_01",
} as const;

const accepts = (
  schema: {
    readonly safeParse: (value: unknown) => { readonly success: boolean };
  },
  value: unknown,
): boolean => schema.safeParse(value).success;

const result = (method: string, revision: string, change: object = {}) => ({
  commandId: "command_01",
  delivery: "new",
  method,
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: revision,
    commandId: "command_01",
    createdAt: at,
    eventCursor: "4",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "thread_01", type: BOARD_TASK_AGGREGATE_TYPE },
    updatedAt: at,
  },
  task: { ...task, revision, ...change },
});

describe("board owner changes", () => {
  const assign = {
    commandId: "command_01",
    expectedRevision: "1",
    taskId: "task_01",
  };

  it("assigns to one Agent or returns the task to the pool, exactly one", () => {
    expect(
      accepts(boardTaskAssignParametersSchema, { ...assign, assignee: AGENT }),
    ).toBe(true);
    expect(
      accepts(boardTaskAssignParametersSchema, { ...assign, pool: true }),
    ).toBe(true);
    expect(
      accepts(boardTaskAssignParametersSchema, {
        ...assign,
        personAssignee: "actor_person_02",
      }),
    ).toBe(true);
    [
      assign,
      { ...assign, assignee: AGENT, pool: true },
      { ...assign, assignee: AGENT, personAssignee: "actor_person_02" },
      { ...assign, personAssignee: "actor_person_02", pool: true },
      { ...assign, personAssignee: "" },
      { ...assign, pool: false },
      { ...assign, assignee: "reviewer" },
      { ...assign, assignee: AGENT, expectedRevision: "0" },
    ].forEach((parameters) => {
      expect(accepts(boardTaskAssignParametersSchema, parameters)).toBe(false);
    });
  });

  it("promotes a thread by id in a Workspace, with optional needs", () => {
    const promote = {
      commandId: "command_01",
      threadId: "thread_01",
      workspaceId: "workspace_01",
    };
    expect(accepts(boardTaskPromoteParametersSchema, promote)).toBe(true);
    expect(
      accepts(boardTaskPromoteParametersSchema, {
        ...promote,
        as: "planner",
        needs: ["task_01"],
      }),
    ).toBe(true);
    [
      { ...promote, text: "Another text." },
      { ...promote, path: "ops" },
      { commandId: "command_01", threadId: "thread_01" },
    ].forEach((parameters) => {
      expect(accepts(boardTaskPromoteParametersSchema, parameters)).toBe(false);
    });
  });

  it("replaces needs with a list, an empty one included", () => {
    const replace = {
      commandId: "command_01",
      expectedRevision: "3",
      needs: ["task_01", "task_02"],
      taskId: "task_03",
    };
    expect(accepts(boardTaskNeedsReplaceParametersSchema, replace)).toBe(true);
    expect(
      accepts(boardTaskNeedsReplaceParametersSchema, { ...replace, needs: [] }),
    ).toBe(true);
    [
      { ...replace, needs: ["task_01", "task_01"] },
      { ...replace, needs: undefined },
      { ...replace, expectedRevision: undefined },
    ].forEach((parameters) => {
      expect(accepts(boardTaskNeedsReplaceParametersSchema, parameters)).toBe(
        false,
      );
    });
  });

  it("binds each result to its receipt, a ready or waiting task, and a promotion to revision 1", () => {
    expect(
      accepts(boardTaskAssignResultSchema, result("board.task.assign", "2")),
    ).toBe(true);
    expect(
      accepts(
        boardTaskAssignResultSchema,
        result("board.task.assign", "2", {
          assignee: undefined,
          personAssignee: "actor_person_02",
          state: "triage",
        }),
      ),
    ).toBe(true);
    expect(
      accepts(
        boardTaskNeedsReplaceResultSchema,
        result("board.task.needs.replace", "4", { state: "waiting" }),
      ),
    ).toBe(true);
    expect(
      accepts(boardTaskPromoteResultSchema, result("board.task.promote", "1")),
    ).toBe(true);
    expect(
      accepts(boardTaskPromoteResultSchema, result("board.task.promote", "2")),
    ).toBe(false);
    expect(
      accepts(
        boardTaskAssignResultSchema,
        result("board.task.assign", "2", { state: "completed" }),
      ),
    ).toBe(false);
    const mismatched = result("board.task.assign", "2");
    expect(
      accepts(boardTaskAssignResultSchema, {
        ...mismatched,
        receipt: { ...mismatched.receipt, aggregateRevision: "3" },
      }),
    ).toBe(false);
  });
});
