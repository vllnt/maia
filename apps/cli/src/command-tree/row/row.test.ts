import assert from "node:assert/strict";
import test from "node:test";

import type { TreeFragment } from "./index.js";

void test("a fragment pairs group rows with leaf rows that name their runner by module and export", () => {
  const fragment: TreeFragment = {
    groups: [["demo", "Run a demo."]],
    leaves: [
      [
        "demo run",
        0,
        "",
        "Run the demo.",
        { run: [() => Promise.resolve({}), "runDemo"] },
      ],
    ],
  };
  const [leaf] = fragment.leaves;
  assert.equal(leaf?.[0], "demo run");
  assert.equal(leaf?.[4].run[1], "runDemo");
});
