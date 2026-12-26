import assert from "node:assert/strict";
import test from "node:test";

import { PROJECT_TREE } from "../index.js";

import { WORKSPACE_CONTAINER_LEAVES } from "./index.js";

void test("ends the project tree with the workspace and container leaves", () => {
  const slice = WORKSPACE_CONTAINER_LEAVES;
  assert.ok(slice.length > 0);
  assert.deepEqual(PROJECT_TREE.leaves.slice(-slice.length), slice);
});
