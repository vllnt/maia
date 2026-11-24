import assert from "node:assert/strict";
import test from "node:test";

import type { BoardTaskListResult, BoardTaskShowResult } from "@maiaos/sdk";

import { boardRefusalHint, formatBoardResult } from "./format.js";

const at = "2026-11-23T09:00:00.000Z";
const operator = { id: "actor_local_user", kind: "person" } as const;
const summary = {
  createdAt: at,
  id: "task_01",
  labels: [],
  ownedBy: "board",
  path: "dev",
  revision: "2",
  schemaVersion: "maia.board/v1",
  state: "claimed",
  title: "Fix the login.",
  updatedAt: at,
  workspaceId: "workspace_01",
} as const;
const claim = {
  claimant: {
    agent: "worker",
    kind: "session",
    sessionId: "session_01",
    via: operator,
  },
  claimedAt: at,
  leaseExpiresAt: "2026-11-23T09:05:00.000Z",
} as const;

void test("board text lists each task with its claimant and the next cursor", () => {
  const result: BoardTaskListResult = {
    items: [
      { ...summary, claim },
      { ...summary, id: "task_02", revision: "1", state: "ready" },
    ],
    method: "board.task.list",
    nextCursor: "7",
  };
  assert.equal(
    formatBoardResult({ command: result.method, result }),
    [
      "TASK     STATE    REVISION  PATH  CLAIMANT                                  TITLE",
      "task_01  claimed  2         dev   worker via actor_local_user (session_01)  Fix the login.",
      "task_02  ready    1         dev   -                                         Fix the login.",
      "next: --after 7",
      "",
    ].join("\n"),
  );
});

void test("board text shows a failed task's reason and its thread, with control characters replaced", () => {
  const result: BoardTaskShowResult = {
    messages: [
      {
        author: operator,
        createdAt: at,
        id: "task_01",
        labels: [],
        links: [],
        schemaVersion: "maia.board/v1",
        text: "Fix the login.\u001B[2J",
        threadId: "task_01",
      },
    ],
    method: "board.task.show",
    task: {
      ...summary,
      reason: "The build broke.",
      revision: "3",
      state: "failed",
      text: "Fix the login.\u001B[2J",
    },
  };
  assert.equal(
    formatBoardResult({ command: result.method, result }),
    [
      "task_01\tfailed\trevision=3\tdev\tFix the login.",
      "reason: The build broke.",
      "",
      `task_01\t${at}\tactor_local_user`,
      "Fix the login.�[2J",
      "",
    ].join("\n"),
  );
});

void test("board refusals name their reason, and the next command with the ids the request named", () => {
  assert.equal(
    boardRefusalHint("claim_lost", { taskId: "task_01" }),
    "Reason: claim_lost. Next: maia board tasks show task_01",
  );
  assert.equal(
    boardRefusalHint("board_no_ready_task"),
    "Reason: board_no_ready_task. Next: maia board tasks list --workspace <workspace-id> --state ready",
  );
  assert.equal(
    boardRefusalHint("storage_conflict", {
      commandId: "command_01",
      taskId: "task_01",
    }),
    "Reason: storage_conflict. Next: maia receipt show command_01",
  );
  assert.equal(
    boardRefusalHint("resource_not_found", { taskId: "task_01" }),
    "Reason: resource_not_found.",
  );
});
