import assert from "node:assert/strict";
import test from "node:test";

import { SESSION_TREE } from "../index.js";

import { SESSION_LIFECYCLE_LEAVES, SESSION_TURN_LEAVES } from "./index.js";

void test("ends the session tree with the lifecycle leaves, then the turn leaves", () => {
  const slices = [...SESSION_LIFECYCLE_LEAVES, ...SESSION_TURN_LEAVES];
  assert.ok(SESSION_LIFECYCLE_LEAVES.length > 0);
  assert.ok(SESSION_TURN_LEAVES.length > 0);
  assert.deepEqual(SESSION_TREE.leaves.slice(-slices.length), slices);
});
