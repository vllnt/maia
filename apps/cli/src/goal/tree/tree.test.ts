import assert from "node:assert/strict";
import test from "node:test";

import { treeNodes } from "../../command-tree/index.js";

import { GOAL_TREE } from "./tree.js";

void test("names an exported runner for every goal leaf", async () => {
  const missing = await Promise.all(
    GOAL_TREE.leaves.map(async (row) => {
      const [load, name] = row[4].run;
      return typeof Reflect.get(await load(), name) === "function"
        ? []
        : [row[0]];
    }),
  );
  assert.equal(GOAL_TREE.leaves.length, 6);
  assert.deepEqual(missing.flat(), []);
});

void test("offers exactly set, show, update, mark, transition and clear, each for one Session by its ID", () => {
  const goal = treeNodes().filter(({ path }) => path[0] === "goal");
  assert.deepEqual(
    goal.map(({ path }) => path.join(" ")),
    [
      "goal",
      "goal set",
      "goal show",
      "goal update",
      "goal mark",
      "goal transition",
      "goal clear",
    ],
  );
  assert.deepEqual(goal.flatMap(({ operations }) => operations).toSorted(), [
    "goal.clear",
    "goal.mark",
    "goal.set",
    "goal.show",
    "goal.transition",
    "goal.update",
  ]);
  assert.deepEqual(
    GOAL_TREE.leaves
      .filter((row) => row[4].route !== "<session-id>")
      .map(([usage]) => usage),
    [],
  );
});
