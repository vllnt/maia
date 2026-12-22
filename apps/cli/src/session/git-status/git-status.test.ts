import assert from "node:assert/strict";
import test from "node:test";

import { makeTestCli } from "../../testing/cli.js";
import {
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

const status = {
  ahead: 2,
  baseRef: "main",
  baseRevision: "a".repeat(40),
  behind: 1,
  branch: "maia/workspace_1",
  changedFiles: 3,
  dirty: true,
  headRevision: "b".repeat(40),
  method: "session.git.status",
  observedAt: "2026-11-26T09:00:00.000Z",
  sessionId: "session_1",
  upstream: { ahead: 0, behind: 4, name: "origin/maia/workspace_1" },
};

const run = async (argv: readonly string[], answer: ScriptedAnswer) => {
  const seen: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const transport = scriptedTransport((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    seen.push(payload);
    return answer;
  });
  const code = await makeTestCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport)),
      NO_REMOTE_NODES,
    ),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, seen, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("session git status reads one Session and prints its counts, or unknown where the Node has none", async () => {
  const json = await run(["--json", "session", "git", "status", "session_1"], {
    ok: true,
    result: status,
  });
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen, [
    { method: "session.git.status", parameters: { sessionId: "session_1" } },
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "session.git.status",
    result: status,
  });
  const human = await run(["session", "git", "status", "session_1"], {
    ok: true,
    result: status,
  });
  assert.equal(
    human.stdout,
    [
      "branch\tmaia/workspace_1",
      `head\t${"b".repeat(40)}`,
      `base\tmain ${"a".repeat(40)}\tahead 2 behind 1`,
      "upstream\torigin/maia/workspace_1\tahead 0 behind 4",
      "changed\t3 (dirty)",
      "observed\t2026-11-26T09:00:00.000Z",
      "",
    ].join("\n"),
  );
  const {
    ahead: _ahead,
    baseRevision: _base,
    behind: _behind,
    branch: _branch,
    upstream: _upstream,
    ...unread
  } = status;
  const detached = await run(["session", "git", "status", "session_1"], {
    ok: true,
    result: { ...unread, changedFiles: 0, dirty: false },
  });
  assert.match(detached.stdout, /^branch\t\(detached\)\n/u);
  assert.match(
    detached.stdout,
    /\nbase\tmain \(no longer a commit\)\tunknown\n/u,
  );
  assert.match(detached.stdout, /\nupstream\tnone\nchanged\t0 \(clean\)\n/u);
});

void test("session git status needs exactly one Session", async () => {
  const missing = await run(["session", "git", "status"], {
    ok: true,
    result: status,
  });
  assert.deepEqual([missing.code, missing.seen], [64, []]);
  assert.match(missing.stderr, /maia session git status <session-id>/u);
});
