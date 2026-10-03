import assert from "node:assert/strict";
import test from "node:test";

import { nodeHealth } from "./node-health.ts";

void test("a Node's health reads as one word for each state", () => {
  assert.deepEqual(
    (["ready", "stale", "unreachable", "connecting"] as const).map(
      (health) => nodeHealth(health).label,
    ),
    ["Connected", "Not seen lately", "Unreachable", "Connecting…"],
  );
});
