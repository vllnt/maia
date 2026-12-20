import assert from "node:assert/strict";
import test from "node:test";

import { INTEGRATION_TREE } from "./tree.js";

void test("names an exported runner for every integration leaf", async () => {
  const missing = await Promise.all(
    INTEGRATION_TREE.leaves.map(async (row) => {
      const [load, runner] = row[4].run;
      return typeof Reflect.get(await load(), runner) === "function"
        ? []
        : [row[0]];
    }),
  );
  assert.deepEqual(missing.flat(), []);
});
