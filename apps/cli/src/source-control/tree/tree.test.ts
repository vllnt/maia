import assert from "node:assert/strict";
import test from "node:test";

import { treeNodes } from "../../command-tree/index.js";

import { SOURCE_CONTROL_TREE } from "./tree.js";

void test("offers one status leaf, which reads source-control.status and routes to no Node by argument", () => {
  const nodes = treeNodes().filter(({ path }) => path[0] === "source-control");
  assert.deepEqual(
    nodes.map(({ path }) => path.join(" ")),
    ["source-control", "source-control status"],
  );
  assert.deepEqual(
    nodes.flatMap(({ operations }) => operations),
    ["source-control.status"],
  );
  assert.equal(
    SOURCE_CONTROL_TREE.leaves.every((row) => !("route" in row[4])),
    true,
  );
});
