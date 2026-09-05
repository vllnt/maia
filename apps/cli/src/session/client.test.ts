import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createSession } from "./client.js";

void test("rejects invalid session creation before local-node discovery", async () => {
  const previousMode = process.env.MAIA_CLI_TEST_MODE;
  const previousRoot = process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
  process.env.MAIA_CLI_TEST_MODE = "1";
  delete process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
  try {
    const result = await createSession({
      workspaceId: "invalid workspace",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error.code, "invalid_argument");
  } finally {
    if (previousMode === undefined) delete process.env.MAIA_CLI_TEST_MODE;
    else process.env.MAIA_CLI_TEST_MODE = previousMode;
    if (previousRoot === undefined)
      delete process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
    else process.env.MAIA_CLI_TEST_RUNTIME_ROOT = previousRoot;
  }
});

void test("omits session recovery when node discovery fails", async () => {
  const runtimeRoot = await mkdtemp(join(tmpdir(), "maia-session-recovery-"));
  const previousMode = process.env.MAIA_CLI_TEST_MODE;
  const previousRoot = process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
  process.env.MAIA_CLI_TEST_MODE = "1";
  process.env.MAIA_CLI_TEST_RUNTIME_ROOT = runtimeRoot;
  try {
    const result = await createSession({
      workspaceId: "workspace_01",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error.code, "node_unavailable");
    assert.equal(result.recovery, undefined);
  } finally {
    if (previousMode === undefined) delete process.env.MAIA_CLI_TEST_MODE;
    else process.env.MAIA_CLI_TEST_MODE = previousMode;
    if (previousRoot === undefined)
      delete process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
    else process.env.MAIA_CLI_TEST_RUNTIME_ROOT = previousRoot;
    await rm(runtimeRoot, { force: true, recursive: true });
  }
});
