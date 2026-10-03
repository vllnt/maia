import assert from "node:assert/strict";
import test from "node:test";

import { NODE_TREE } from "./tree.js";

void test("names an exported runner for every node leaf", async () => {
  const missing = await Promise.all(
    NODE_TREE.leaves.map(async (row) => {
      const [load, name] = row[4].run;
      return typeof Reflect.get(await load(), name) === "function"
        ? []
        : [row[0]];
    }),
  );
  assert.deepEqual(missing.flat(), []);
});
