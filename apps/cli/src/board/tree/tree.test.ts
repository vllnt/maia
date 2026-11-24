import assert from "node:assert/strict";
import test from "node:test";

import { BOARD_TREE } from "./tree.js";

void test("names an exported runner for every board leaf", async () => {
  const missing = await Promise.all(
    BOARD_TREE.leaves.map(async (row) => {
      const [load, name] = row[4].run;
      return typeof Reflect.get(await load(), name) === "function"
        ? []
        : [row[0]];
    }),
  );
  assert.deepEqual(missing.flat(), []);
});
