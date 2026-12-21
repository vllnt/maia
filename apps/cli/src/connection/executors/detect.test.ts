import assert from "node:assert/strict";
import test from "node:test";

import { makeTestCli } from "../../testing/cli.js";
import {
  absentNodeConnector,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

const item = (
  harnessId: string,
  displayName: string,
  observed: Readonly<Record<string, unknown>>,
) => ({
  authorized: false,
  displayName,
  harnessId,
  selected: false,
  ...observed,
});

/** The Node's five-item catalog, with every status once and `detected` twice. */
const INVENTORY = {
  items: [
    item("codex", "Codex", { detected: true, status: "detected" }),
    item("cursor", "Cursor", {
      detected: false,
      reason: "executable_not_found",
      status: "not_detected",
    }),
    item("grok", "Grok", {
      detected: false,
      reason: "platform_unsupported",
      status: "unsupported",
    }),
    item("mistral-vibe", "Mistral Vibe", {
      detected: false,
      reason: "permission_denied",
      status: "indeterminate",
    }),
    item("pi", "Pi", { detected: true, status: "detected" }),
  ],
  method: "harness.installed.list",
  schemaVersion: 2,
};

const LISTED: ScriptedAnswer = { ok: true, result: INVENTORY };
const REFUSED: ScriptedAnswer = {
  error: {
    code: "role_denied",
    message: "This role may not read the installed harnesses.",
    retryable: false,
  },
  ok: false,
};

/** The CLI's own dependencies over a scripted Node, or over no Node at all. */
const runDetect = async (argv: readonly string[], answer?: ScriptedAnswer) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(
      answer === undefined
        ? absentNodeConnector
        : scriptedConnector(
            scriptedConnection(scriptedTransport(() => answer, requests)),
          ),
    ),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, requests, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("executors detect --json prints the Node's inventory unchanged, from one request with empty parameters", async () => {
  const detected = await runDetect(["--json", "executors", "detect"], LISTED);
  assert.equal(detected.code, 0);
  assert.deepEqual(detected.requests, [
    { method: "harness.installed.list", parameters: {} },
  ]);
  assert.deepEqual(JSON.parse(detected.stdout).result, {
    command: "harness.installed.list",
    result: INVENTORY,
  });
  assert.equal(detected.stderr, "");
});

void test("executors detect prints one row per harness with its status, and the reason of one the Node did not detect", async () => {
  const detected = await runDetect(["executors", "detect"], LISTED);
  assert.equal(detected.code, 0);
  assert.deepEqual(
    detected.stdout
      .trimEnd()
      .split("\n")
      .map((line) => line.split(/ {2,}/u)),
    [
      ["HARNESS", "STATUS", "REASON"],
      ["codex", "detected", "-"],
      ["cursor", "not_detected", "executable_not_found"],
      ["grok", "unsupported", "platform_unsupported"],
      ["mistral-vibe", "indeterminate", "permission_denied"],
      ["pi", "detected", "-"],
    ],
  );
});

void test("executors detect refuses an argument or a flag before any request", async () => {
  const runs = await Promise.all([
    runDetect(["executors", "detect", "extra"], LISTED),
    runDetect(["executors", "detect", "--refresh"], LISTED),
  ]);
  assert.deepEqual(
    runs.map(({ code, requests, stdout }) => [code, requests, stdout]),
    [
      [64, [], ""],
      [64, [], ""],
    ],
  );
});

void test("executors detect reports an unreachable Node as unavailable, with nothing on stdout", async () => {
  const absent = await runDetect(["--json", "executors", "detect"]);
  assert.equal(absent.code, 69);
  assert.equal(absent.stdout, "");
  const failure = JSON.parse(absent.stderr) as {
    readonly error: { readonly code: string };
    readonly ok: boolean;
  };
  assert.deepEqual(
    [failure.ok, failure.error.code],
    [false, "node_unavailable"],
  );
});

void test("executors detect passes the Node's refusal on with its exit code", async () => {
  const refused = await runDetect(["--json", "executors", "detect"], REFUSED);
  assert.equal(refused.code, 77);
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /"code":"role_denied"/u);
});
