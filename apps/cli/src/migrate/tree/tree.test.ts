import assert from "node:assert/strict";
import test from "node:test";

import { MIGRATE_TREE } from "./tree.js";

void test("names an exported runner for every migrate leaf", async () => {
  const missing = await Promise.all(
    MIGRATE_TREE.leaves.map(async (row) => {
      const [load, name] = row[4].run;
      return typeof Reflect.get(await load(), name) === "function"
        ? []
        : [row[0]];
    }),
  );
  assert.deepEqual(missing.flat(), []);
});
