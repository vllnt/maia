import assert from "node:assert/strict";
import test from "node:test";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedSessionMarks,
} from "../../testing/scripted-node.js";

/** The wire value that restores the model default. */
const defaultEffort: null = JSON.parse("null");

const at = "2026-10-03T12:00:00.000Z";
const changed = {
  delivery: "new",
  method: "session.settings.set",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "3",
    commandId: "command_settings",
    createdAt: at,
    eventCursor: "9",
    method: "session.settings.set",
    receiptId: "receipt_settings",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_1", type: "session" },
    updatedAt: at,
  },
  session: {
    createdAt: at,
    executor: {
      connectionId: "connection_codex",
      effort: "high",
      kind: "codex-cli",
      model: "gpt-next",
    },
    id: "session_1",
    projectId: "project_1",
    revision: "3",
    schemaVersion: 4,
    state: "idle",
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

void test("session set sends the model and effort at the revision and prints what the next turn takes", async () => {
  const argv = [
    "session",
    "set",
    "session_1",
    "--model",
    "gpt-next",
    "--effort",
    "high",
    "--expected-revision",
    "2",
    "--command-id",
    "command_settings",
  ];
  const json = await run(["--json", ...argv], { ok: true, result: changed });
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen, [
    {
      method: "session.settings.set",
      parameters: {
        commandId: "command_settings",
        effort: "high",
        expectedRevision: "2",
        model: "gpt-next",
        sessionId: "session_1",
      },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "session.settings.set",
    result: {
      delivery: "new",
      effort: "high",
      executor: "codex-cli",
      model: "gpt-next",
      receipt: changed.receipt,
      revision: "3",
      sessionId: "session_1",
    },
  });
  const human = await run(argv, { ok: true, result: changed });
  assert.equal(
    human.stdout,
    "session_1\tcodex-cli\tmodel gpt-next\teffort high\trevision 3\n",
  );
});

void test("session set sends the effort alone, and refuses no setting or an unknown level before the Node", async () => {
  const effortOnly = await run(
    [
      "session",
      "set",
      "session_1",
      "--effort",
      "low",
      "--expected-revision",
      "2",
      "--command-id",
      "command_settings",
    ],
    { ok: true, result: changed },
  );
  assert.deepEqual(effortOnly.seen, [
    {
      method: "session.settings.set",
      parameters: {
        commandId: "command_settings",
        effort: "low",
        expectedRevision: "2",
        sessionId: "session_1",
      },
    },
  ]);
  const none = await run(
    ["session", "set", "session_1", "--expected-revision", "2"],
    { ok: true, result: changed },
  );
  const unknown = await run(
    [
      "session",
      "set",
      "session_1",
      "--effort",
      "huge",
      "--expected-revision",
      "2",
    ],
    { ok: true, result: changed },
  );
  assert.deepEqual(
    [none.code, none.seen, unknown.code, unknown.seen],
    [64, [], 64, []],
  );
  assert.match(none.stderr, /--model', '--effort' or both/u);
});

void test("session set reports the Node's refusal of an executor that takes no change while it runs", async () => {
  const refused = await run(
    [
      "session",
      "set",
      "session_1",
      "--effort",
      "low",
      "--expected-revision",
      "2",
    ],
    {
      error: {
        code: "command_not_implemented",
        message:
          "Session session_1 runs pi, which takes no new model or effort while it runs: switch to a new Session with 'maia session switch'.",
        retryable: false,
      },
      ok: false,
    },
  );
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /maia session switch/u);
});

void test("session set restores the model default effort through the Node", async () => {
  const result = await run(
    [
      "session",
      "set",
      "session_1",
      "--effort",
      "default",
      "--expected-revision",
      "2",
      "--command-id",
      "command_settings",
    ],
    { ok: true, result: changed },
  );
  assert.equal(result.code, 0);
  assert.deepEqual(result.seen, [
    {
      method: "session.settings.set",
      parameters: {
        commandId: "command_settings",
        effort: defaultEffort,
        expectedRevision: "2",
        sessionId: "session_1",
      },
    },
  ]);
});
