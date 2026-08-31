import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { interruptTurn, sendTurn } from "./client.js";

const withTestRuntime = async (run: () => Promise<void>): Promise<void> => {
  const runtimeRoot = await mkdtemp(join(tmpdir(), "maia-turn-recovery-"));
  const previousMode = process.env.MAIA_CLI_TEST_MODE;
  const previousRoot = process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
  process.env.MAIA_CLI_TEST_MODE = "1";
  process.env.MAIA_CLI_TEST_RUNTIME_ROOT = runtimeRoot;
  try {
    await run();
  } finally {
    if (previousMode === undefined) delete process.env.MAIA_CLI_TEST_MODE;
    else process.env.MAIA_CLI_TEST_MODE = previousMode;
    if (previousRoot === undefined)
      delete process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
    else process.env.MAIA_CLI_TEST_RUNTIME_ROOT = previousRoot;
    await rm(runtimeRoot, { force: true, recursive: true });
  }
};

void test("rejects invalid turn input before local-node discovery", async () => {
  await withTestRuntime(async () => {
    const result = await sendTurn({
      expectedRevision: "1",
      prompt: "",
      sessionId: "session_01",
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "invalid_argument");
    assert.equal(result.recovery, undefined);
  });
});

void test("preserves the generated turn command ID for unknown outcomes", async () => {
  await withTestRuntime(async () => {
    const result = await sendTurn({
      expectedRevision: "1",
      prompt: "Inspect the repository.",
      sessionId: "session_01",
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "node_unavailable");
    assert.match(result.recovery?.commandId ?? "", /^command_[a-f0-9]{32}$/u);
  });
});

void test("rejects invalid turn interrupt input before local-node discovery", async () => {
  await withTestRuntime(async () => {
    const result = await interruptTurn({
      expectedRevision: "1",
      turnId: "turn/invalid",
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "invalid_argument");
    assert.equal(result.recovery, undefined);
  });
});

void test("preserves the generated interrupt command ID for unknown outcomes", async () => {
  await withTestRuntime(async () => {
    const result = await interruptTurn({
      expectedRevision: "1",
      turnId: "turn_01",
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "node_unavailable");
    assert.match(result.recovery?.commandId ?? "", /^command_[a-f0-9]{32}$/u);
  });
});
