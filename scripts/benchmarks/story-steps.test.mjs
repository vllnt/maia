import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { stoppedBy } from "./measure.mjs";
import {
  forget,
  readyNode,
  sandboxFixture,
  startDocumented,
  tearDown,
} from "./measure-node.mjs";
import { driveFlow, StoryFailure } from "./onboarding-drive.mjs";

/**
 * Installed programs that log each call: `maia node start` exits with
 * `startCode`, `maia --json status` names `pid`, and `maia-node` itself
 * logs and exits 1, so a story that spawns it in place of `maia node start` shows
 * in the log.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<{ pid: number; startCode: number }>} behaviour
 */
const loggedProduct = (context, { pid, startCode }) => {
  const folder = mkdtempSync(join(tmpdir(), "story-steps-"));
  context.after(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const log = join(folder, "calls.log");
  writeFileSync(
    join(folder, "maia"),
    [
      "#!/bin/sh",
      `echo "maia $*" >> '${log}'`,
      'case "$*" in',
      `  "node start") echo "the Node did not answer ready" >&2; exit ${String(startCode)} ;;`,
      `  "--json status") echo '{"ok":true,"result":{"pid":${String(pid)}}}' ;;`,
      "esac",
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  writeFileSync(
    join(folder, "maia-node"),
    `#!/bin/sh\necho "maia-node $*" >> '${log}'\nexit 1\n`,
    { mode: 0o700 },
  );
  return {
    calls: () =>
      existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
    product: { cli: join(folder, "maia"), node: join(folder, "maia-node") },
  };
};

void test("a story's Node starts with maia node start and takes the PID maia status names", async (context) => {
  const running = spawn("sleep", ["30"], { stdio: "ignore" });
  context.after(() => running.kill("SIGKILL"));
  const pid = running.pid ?? 0;
  const { calls, product } = loggedProduct(context, { pid, startCode: 0 });
  const fixture = await sandboxFixture(product);
  try {
    const node = await startDocumented(fixture);
    assert.equal(node.pid, pid);
    assert.deepEqual(fixture.nodes, [pid]);
    assert.deepEqual(calls(), ["maia node start", "maia --json status"]);
    forget(fixture, pid);
    assert.deepEqual(fixture.nodes, []);
  } finally {
    await tearDown(fixture);
  }
});

void test("a story fails, naming the step, when maia node start fails, and never spawns maia-node itself", async (context) => {
  const { calls, product } = loggedProduct(context, { pid: 1, startCode: 74 });
  const refused = await readyNode({ product }).catch(
    (/** @type {unknown} */ error) => error,
  );
  assert.ok(refused instanceof StoryFailure, String(refused));
  assert.match(
    refused.message,
    /^maia node start exited 74: the Node did not answer ready/u,
  );
  assert.deepEqual(calls(), ["maia node start"]);
  assert.deepEqual(stoppedBy(refused), { failed: refused.message });
});

const FAILING_FLOW = [
  "## 1. Start",
  "",
  "```sh",
  "false",
  "```",
  "",
  "## 2. Send",
  "",
  "```sh",
  "maia session create --project p --text hi",
  "```",
  "",
].join("\n");

void test("a typed quick-start line that exits non-zero fails the first run instead of blocking it", async () => {
  const refused = await driveFlow({ markdown: FAILING_FLOW }).catch(
    (/** @type {unknown} */ error) => error,
  );
  assert.ok(refused instanceof StoryFailure, String(refused));
  assert.match(refused.message, /^a typed line: '.*false' exited with 1/u);
  assert.deepEqual(stoppedBy(refused), {
    failed: refused.message.slice(0, 600),
  });
  assert.deepEqual(stoppedBy(new Error("no agent CLI on this PATH")), {
    blocked: "no agent CLI on this PATH",
  });
});
