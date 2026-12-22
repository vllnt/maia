import assert from "node:assert/strict";
import test from "node:test";

import type { CliDependencies } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedSessionMarks,
} from "../../../testing/scripted-node.js";

const at = "2026-10-03T12:00:00.000Z";
const renamed = {
  delivery: "new",
  method: "session.rename",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "3",
    commandId: "command_rename",
    createdAt: at,
    eventCursor: "9",
    method: "session.rename",
    receiptId: "receipt_rename",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_1", type: "session" },
    updatedAt: at,
  },
  session: {
    createdAt: at,
    id: "session_1",
    projectId: "project_1",
    revision: "3",
    schemaVersion: 4,
    state: "idle",
    title: "Fix the build",
    updatedAt: at,
    workspaceId: "workspace_1",
    workspaceRevision: "1",
  },
};

const run = async (argv: readonly string[], answer: ScriptedAnswer) => {
  const seen: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const node = scriptedSessionMarks((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    seen.push(payload);
    return answer;
  });
  const code = await makeTestCli(node as CliDependencies)(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, seen, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("session rename sends the title at the revision with a command ID and prints the receipt", async () => {
  const json = await run(
    [
      "--json",
      "session",
      "rename",
      "session_1",
      "--title",
      "Fix the build",
      "--expected-revision",
      "2",
      "--command-id",
      "command_rename",
    ],
    { ok: true, result: renamed },
  );
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen, [
    {
      method: "session.rename",
      parameters: {
        commandId: "command_rename",
        expectedRevision: "2",
        sessionId: "session_1",
        title: "Fix the build",
      },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "session.rename",
    result: {
      delivery: "new",
      receipt: renamed.receipt,
      revision: "3",
      sessionId: "session_1",
      title: "Fix the build",
    },
  });
  const human = await run(
    [
      "session",
      "rename",
      "session_1",
      "--title",
      "Fix the build",
      "--expected-revision",
      "2",
      "--command-id",
      "command_rename",
    ],
    { ok: true, result: renamed },
  );
  assert.equal(human.stdout, "session_1\tFix the build\trevision 3\n");
});

void test("session rename needs a title and reports a stale revision as the Node's conflict", async () => {
  const missing = await run(
    ["session", "rename", "session_1", "--expected-revision", "2"],
    { ok: true, result: renamed },
  );
  const stale = await run(
    [
      "session",
      "rename",
      "session_1",
      "--title",
      "x",
      "--expected-revision",
      "1",
    ],
    {
      error: {
        code: "storage_conflict",
        message:
          "The session revision changed before the rename: it is now 3; retry at that revision with the same command id.",
        retryable: true,
      },
      ok: false,
    },
  );
  assert.deepEqual([missing.code, missing.seen], [64, []]);
  assert.equal(stale.code, 75);
  assert.match(
    JSON.stringify(stale.seen),
    /"commandId":"command_[0-9a-f]{32}"/u,
  );
  assert.match(stale.stderr, /it is now 3/u);
});
