import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  configureWorkspaceExecution,
  showWorkspaceExecution,
} from "../project-workspace/client.js";

const withMissingTestNode = async (run: () => Promise<void>): Promise<void> => {
  const runtimeRoot = await mkdtemp(join(tmpdir(), "maia-execution-cli-"));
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

void test("rejects malformed execution input before node discovery", async () => {
  const invalidShow = await showWorkspaceExecution("bad workspace");
  const invalidConfigure = await configureWorkspaceExecution({
    expectedRevision: "9223372036854775808",
    operation: "clear",
    workspaceId: "workspace_01",
  });

  assert.equal(invalidShow.ok, false);
  assert.equal(invalidShow.error.code, "invalid_argument");
  assert.equal(invalidConfigure.ok, false);
  assert.equal(invalidConfigure.error.code, "invalid_argument");
});

void test("preserves the generated command ID for unknown mutation outcome", () =>
  withMissingTestNode(async () => {
    const result = await configureWorkspaceExecution({
      expectedRevision: "1",
      operation: "clear",
      workspaceId: "workspace_01",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error.code, "node_unavailable");
    assert.match(result.recovery?.commandId ?? "", /^command_[a-f0-9]{32}$/u);
  }));
