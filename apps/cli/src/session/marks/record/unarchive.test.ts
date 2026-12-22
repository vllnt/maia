import assert from "node:assert/strict";
import test from "node:test";

import type { CliDependencies } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedSessionMarks,
} from "../../../testing/scripted-node.js";

const at = "2026-12-05T12:00:00.000Z";

const result = {
  delivery: "new",
  method: "session.unarchive",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "5",
    commandId: "command_unarchive",
    createdAt: at,
    eventCursor: "9",
    method: "session.unarchive",
    receiptId: "receipt_unarchive",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_1", type: "session" },
    updatedAt: at,
  },
  session: {
    createdAt: at,
    id: "session_1",
    projectId: "project_1",
    revision: "5",
    schemaVersion: 4,
    state: "stopped",
    updatedAt: at,
    workspaceId: "workspace_1",
    workspaceRevision: "1",
  },
} as const;

const run = async (argv: readonly string[], answer: ScriptedAnswer) => {
  const seen: unknown[] = [];
  const output: string[] = [];
  const node = scriptedSessionMarks((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    seen.push(payload);
    return answer;
  });
  const code = await makeTestCli(node as CliDependencies)(argv, "0.0.0", {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  });
  return { code, output: output.join(""), seen };
};

const argv = [
  "session",
  "unarchive",
  "session_1",
  "--expected-revision",
  "4",
  "--command-id",
  "command_unarchive",
];

void test("session unarchive restores the Session at the revision with a command ID and prints the receipt", async () => {
  const json = await run(["--json", ...argv], { ok: true, result });
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen, [
    {
      method: "session.unarchive",
      parameters: {
        commandId: "command_unarchive",
        expectedRevision: "4",
        sessionId: "session_1",
      },
    },
  ]);
  assert.deepEqual(JSON.parse(json.output).result, {
    command: "session.unarchive",
    result: {
      delivery: "new",
      receipt: result.receipt,
      revision: "5",
      sessionId: "session_1",
      state: "stopped",
    },
  });
  const text = await run(argv, { ok: true, result });
  assert.equal(text.output, "session_1\trestored\tstopped\trevision 5\n");
});

void test("session unarchive needs the revision the caller read", async () => {
  const missing = await run(["session", "unarchive", "session_1"], {
    ok: true,
    result,
  });
  assert.notEqual(missing.code, 0);
  assert.deepEqual(missing.seen, []);
});
