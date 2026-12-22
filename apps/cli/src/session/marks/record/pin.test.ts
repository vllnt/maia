import assert from "node:assert/strict";
import test from "node:test";

import type { CliDependencies } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedSessionMarks,
} from "../../../testing/scripted-node.js";

const at = "2026-12-04T12:00:00.000Z";

const result = (pinned: boolean) => ({
  delivery: "new",
  method: "session.pin",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "3",
    commandId: "command_pin",
    createdAt: at,
    eventCursor: "9",
    method: "session.pin",
    receiptId: "receipt_pin",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_1", type: "session" },
    updatedAt: at,
  },
  session: {
    createdAt: at,
    id: "session_1",
    ...(pinned ? { pinnedAt: at } : {}),
    projectId: "project_1",
    revision: "3",
    schemaVersion: 4,
    state: "idle",
    updatedAt: at,
    workspaceId: "workspace_1",
    workspaceRevision: "1",
  },
});

const run = async (argv: readonly string[], answer: ScriptedAnswer) => {
  const seen: unknown[] = [];
  const stdout: string[] = [];
  const node = scriptedSessionMarks((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    seen.push(payload);
    return answer;
  });
  const code = await makeTestCli(node as CliDependencies)(argv, "0.0.0", {
    stderr: (text) => stdout.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, seen, stdout: stdout.join("") };
};

void test("session pin sends pinned at the revision with a command ID and prints the receipt", async () => {
  const json = await run(
    [
      "--json",
      "session",
      "pin",
      "session_1",
      "--expected-revision",
      "2",
      "--command-id",
      "command_pin",
    ],
    { ok: true, result: result(true) },
  );
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen, [
    {
      method: "session.pin",
      parameters: {
        commandId: "command_pin",
        expectedRevision: "2",
        pinned: true,
        sessionId: "session_1",
      },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "session.pin",
    result: {
      delivery: "new",
      pinned: true,
      receipt: result(true).receipt,
      revision: "3",
      sessionId: "session_1",
    },
  });
});

void test("session pin --off sends pinned false and prints the Session unpinned", async () => {
  const human = await run(
    [
      "session",
      "pin",
      "session_1",
      "--off",
      "--expected-revision",
      "2",
      "--command-id",
      "command_pin",
    ],
    { ok: true, result: result(false) },
  );
  assert.equal(human.code, 0);
  assert.deepEqual(human.seen, [
    {
      method: "session.pin",
      parameters: {
        commandId: "command_pin",
        expectedRevision: "2",
        pinned: false,
        sessionId: "session_1",
      },
    },
  ]);
  assert.equal(human.stdout, "session_1\tunpinned\trevision 3\n");
});
