import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { readList, readPathRead, readShow, readThreadShow } from "./reads.js";

void test("a task list names its scope and reads each option as written", () => {
  assert.deepEqual(
    Effect.runSync(
      readList([
        "--as",
        "agent_01",
        "--label",
        "topic=release",
        "--limit",
        "5",
        "--state",
        "ready",
        "--workspace",
        "workspace_01",
      ]),
    ),
    {
      as: "agent_01",
      parameters: {
        labels: [{ key: "topic", value: "release" }],
        limit: 5,
        state: "ready",
        workspaceId: "workspace_01",
      },
    },
  );
  assert.throws(
    () => readList([]),
    /Name the tasks to list with --workspace, --session, --project or --in-project\./u,
  );
  assert.throws(
    () => readList(["--state", "nope", "--workspace", "workspace_01"]),
    /Option '--state' must be triage, waiting, ready, claimed, in_review, blocked, completed, failed, cancelled\./u,
  );
});

void test("a task and a thread each show a page of messages", () => {
  assert.deepEqual(
    Effect.runSync(readShow(["--as", "agent_01", "--limit", "3", "task_01"])),
    { as: "agent_01", parameters: { limit: 3, taskId: "task_01" } },
  );
  assert.deepEqual(
    Effect.runSync(readThreadShow(["--after", "7", "thread_01"])),
    { afterCursor: "7", threadId: "thread_01" },
  );
  assert.throws(
    () => readShow(["--limit", "101", "task_01"]),
    /Option '--limit' must be an integer from 1 to 100\./u,
  );
  assert.throws(
    () => readThreadShow([]),
    /The command takes 1 positional argument\./u,
  );
});

void test("a path read needs its Workspace and takes one path", () => {
  assert.deepEqual(
    Effect.runSync(
      readPathRead(["--limit", "2", "--workspace", "workspace_01", "dev"]),
    ),
    { limit: 2, path: "dev", workspaceId: "workspace_01" },
  );
  assert.throws(
    () => readPathRead(["dev", "extra", "--workspace", "workspace_01"]),
    /The command takes 1 positional argument\./u,
  );
});
