import assert from "node:assert/strict";
import test from "node:test";

import { makeCliNodeOperations } from "../local-node/client.js";

import { makeProjectWorkspaceClient } from "./client.js";

const { configureWorkspaceExecution, showWorkspaceExecution } =
  makeProjectWorkspaceClient(makeCliNodeOperations());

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
