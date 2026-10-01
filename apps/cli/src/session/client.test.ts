import assert from "node:assert/strict";
import test from "node:test";

import { makeCliNodeOperations } from "../local-node/client.js";

import { makeSessionClient } from "./client.js";

const { createSession } = makeSessionClient(makeCliNodeOperations());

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
