import assert from "node:assert/strict";
import test from "node:test";

import { PROVIDER_TREE } from "./tree.js";

void test("names an exported runner for every provider leaf", async () => {
  const missing = await Promise.all(
    PROVIDER_TREE.leaves.map(async (row) => {
      const [load, runner] = row[4].run;
      return typeof Reflect.get(await load(), runner) === "function"
        ? []
        : [row[0]];
    }),
  );
  assert.deepEqual(missing.flat(), []);
});
