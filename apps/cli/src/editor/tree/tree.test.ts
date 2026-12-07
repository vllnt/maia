import assert from "node:assert/strict";
import test from "node:test";

import { treeNodes } from "../../command-tree/index.js";

import { EDITOR_TREE } from "./tree.js";

void test("offers a list and an open leaf on this machine's Node alone", () => {
  const nodes = treeNodes().filter(({ path }) => path[0] === "editor");
  assert.deepEqual(
    nodes.map(({ path }) => path.join(" ")),
    ["editor", "editor list", "editor open"],
  );
  assert.deepEqual(
    nodes.flatMap(({ operations }) => operations),
    ["editor.list", "editor.open"],
  );
  assert.equal(
    EDITOR_TREE.leaves.every(
      (row) => "remote" in row[4] && !row[4].remote && !("route" in row[4]),
    ),
    true,
  );
});
