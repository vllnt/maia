import assert from "node:assert/strict";
import test from "node:test";

import type { BoardPathReadResult, BoardThreadShowResult } from "@maiaos/sdk";

import { formatBoardResult, messageRefusalHint } from "./format.js";

const at = "2026-11-23T09:00:00.000Z";
const operator = { id: "actor_local_user", kind: "person" } as const;
const summary = {
  createdAt: at,
  excerpt: "Plan the release.\u001B[2J",
  id: "thread_01",
  lastActivityAt: at,
  path: "dev",
  replyCount: 0,
  schemaVersion: "maia.board/v1",
  workspaceId: "workspace_01",
} as const;

void test("a path read lists the threads with control characters replaced, and says when it is empty", () => {
  const result: BoardPathReadResult = {
    actor: operator,
    items: [summary],
    method: "board.path.read",
  };
  assert.equal(
    formatBoardResult({ command: result.method, result }),
    [
      "THREAD     STATE  REPLIES  ACTIVITY                  PATH  EXCERPT",
      "thread_01  -      0        2026-11-23T09:00:00.000Z  dev   Plan the release.�[2J",
      "",
    ].join("\n"),
  );
  const empty: BoardPathReadResult = { ...result, items: [] };
  assert.equal(
    formatBoardResult({ command: empty.method, result: empty }),
    "No board threads.\n",
  );
});

void test("a thread show keeps a message's line breaks, replaces other control characters and marks a missing author", () => {
  const result: BoardThreadShowResult = {
    actor: operator,
    messages: [
      {
        createdAt: at,
        id: "thread_01",
        labels: [],
        links: [],
        schemaVersion: "maia.board/v1",
        text: "First line.\nSecond\u001B[2J line.",
        threadId: "thread_01",
      },
    ],
    method: "board.thread.show",
    thread: summary,
  };
  assert.equal(
    formatBoardResult({ command: result.method, result }),
    [
      "thread_01\tthread\tdev\treplies=0\tPlan the release.�[2J",
      `last activity: ${at}`,
      "",
      `thread_01\t${at}\t-`,
      "| First line.",
      "| Second�[2J line.",
      "",
    ].join("\n"),
  );
});

void test("a thread show puts a bar before every line of a message, so a reply never forges a header", () => {
  const result: BoardThreadShowResult = {
    actor: operator,
    messages: [
      {
        createdAt: at,
        id: "thread_01",
        labels: [],
        links: [],
        schemaVersion: "maia.board/v1",
        text: `Agreed.\nmessage_99\t${at}\tactor_local_user\n| already barred`,
        threadId: "thread_01",
      },
    ],
    method: "board.thread.show",
    thread: summary,
  };
  const printed = formatBoardResult({ command: result.method, result });
  assert.deepEqual(
    printed.split("\n").filter((line) => line !== "" && !line.startsWith("| ")),
    [
      "thread_01\tthread\tdev\treplies=0\tPlan the release.�[2J",
      `last activity: ${at}`,
      `thread_01\t${at}\t-`,
    ],
  );
  assert.match(printed, /\| message_99\t/u);
  assert.match(printed, /\| \| already barred\n/u);
});

void test("a refusal names its reason, and its next command with the request's own ids", () => {
  assert.equal(
    messageRefusalHint("reply", "storage_conflict", {
      commandId: "command_01",
      threadId: "thread_01",
    }),
    "Reason: storage_conflict. Next: maia receipt show command_01",
  );
  assert.equal(
    messageRefusalHint("post", "role_denied", {}),
    "Reason: role_denied. Next: maia context show",
  );
  assert.equal(
    messageRefusalHint("reply", "board_limit_exceeded", {}),
    "Reason: board_limit_exceeded. Next: maia board reply --help",
  );
  assert.equal(
    messageRefusalHint("reply", "resource_not_found", {
      path: "dev",
      workspaceId: "workspace_01",
    }),
    "Reason: resource_not_found. Next: maia board read dev --workspace workspace_01",
  );
  assert.equal(
    messageRefusalHint("show", "resource_not_found", { threadId: "thread_01" }),
    "Reason: resource_not_found. Next: maia board read <path> --workspace <workspace-id>",
  );
  assert.equal(
    messageRefusalHint("read", "resource_not_found", {}),
    "Reason: resource_not_found. Next: maia workspace list --project <project-id>",
  );
});

void test("a refusal with no helpful next command still names its reason", () => {
  (["post", "read", "reply", "show"] as const).forEach((leaf) => {
    ["board_revision_conflict", "storage_failed"].forEach((code) => {
      assert.equal(messageRefusalHint(leaf, code, {}), `Reason: ${code}.`);
    });
  });
});
