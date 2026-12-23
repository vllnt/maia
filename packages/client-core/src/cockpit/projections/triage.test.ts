import assert from "node:assert/strict";
import test from "node:test";

import {
  emptySelection,
  moveSelection,
  reconcileSelection,
  selectId,
} from "./triage.js";

void test("selection follows the item ID and stops at both ends", () => {
  const ids = ["a", "b", "c"];
  const first = moveSelection(ids, emptySelection, 1);
  assert.equal(first.selectedId, "a");
  assert.equal(moveSelection(ids, first, -1).selectedId, "a");
  const last = moveSelection(ids, selectId(ids, "b"), 5);
  assert.equal(last.selectedId, "c");
  // The Node reorders: the selection stays on "b".
  assert.equal(
    reconcileSelection(["c", "b", "a"], selectId(ids, "b")).selectedId,
    "b",
  );
});

void test("when the selected item leaves, its neighbour takes over", () => {
  const selection = selectId(["a", "b", "c"], "c");
  assert.equal(reconcileSelection(["a", "b"], selection).selectedId, "b");
  assert.equal(reconcileSelection([], selection).selectedId, undefined);
  assert.equal(selectId(["a"], "z").selectedId, undefined);
  assert.equal(reconcileSelection(["a"], emptySelection).selectedId, undefined);
});
