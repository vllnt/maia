import assert from "node:assert/strict";
import test from "node:test";

import { keyAction, type TreeViewNode, visibleRows } from "./tree-model.ts";

const nodes: readonly TreeViewNode[] = [
  {
    id: "a",
    label: "A",
    nodes: [
      { id: "a1", label: "A1", nodes: [{ id: "a1x", label: "A1x" }] },
      { id: "a2", label: "A2" },
    ],
  },
  { id: "b", label: "B" },
];

const idsOf = (open: readonly string[]) =>
  visibleRows(nodes, open).map(({ node }) => node.id);

const act = (open: readonly string[], position: number, key: string) =>
  keyAction(
    { expandedIds: open, rows: visibleRows(nodes, open) },
    position,
    key,
  );

void test("only the children of an open node show, after it, with their depth", () => {
  assert.deepEqual(idsOf([]), ["a", "b"]);
  assert.deepEqual(idsOf(["a"]), ["a", "a1", "a2", "b"]);
  assert.deepEqual(idsOf(["a", "a1"]), ["a", "a1", "a1x", "a2", "b"]);
  assert.deepEqual(idsOf(["a1"]), ["a", "b"]);
  const rows = visibleRows(nodes, ["a", "a1"]);
  assert.deepEqual(
    rows.map(({ level, parentId }) => [level, parentId]),
    [
      [1, undefined],
      [2, "a"],
      [3, "a1"],
      [2, "a"],
      [1, undefined],
    ],
  );
});

void test("Down and Up move to the next and previous row and stop at the ends", () => {
  assert.deepEqual(act(["a"], 0, "ArrowDown"), { id: "a1", kind: "focus" });
  assert.deepEqual(act(["a"], 1, "ArrowUp"), { id: "a", kind: "focus" });
  assert.equal(act(["a"], 0, "ArrowUp"), undefined);
  assert.equal(act(["a"], 3, "ArrowDown"), undefined);
});

void test("Right opens a closed node, then enters it, and does nothing on a leaf", () => {
  assert.deepEqual(act([], 0, "ArrowRight"), { id: "a", kind: "toggle" });
  assert.deepEqual(act(["a"], 0, "ArrowRight"), { id: "a1", kind: "focus" });
  assert.equal(act(["a"], 2, "ArrowRight"), undefined);
});

void test("Left closes an open node, else moves to the row above it in the tree", () => {
  assert.deepEqual(act(["a"], 0, "ArrowLeft"), { id: "a", kind: "toggle" });
  assert.deepEqual(act(["a"], 1, "ArrowLeft"), { id: "a", kind: "focus" });
  assert.equal(act(["a"], 3, "ArrowLeft"), undefined);
});

// The button of a shared Project ignores focus, so keys step over its row.
const withDisabled: readonly TreeViewNode[] = [
  {
    id: "w",
    label: "W",
    nodes: [
      {
        disabled: true,
        id: "p1",
        label: "P1",
        nodes: [{ id: "s1", label: "S1" }],
      },
      {
        id: "p2",
        label: "P2",
        nodes: [{ disabled: true, id: "s2", label: "S2" }],
      },
      { id: "p3", label: "P3" },
    ],
  },
  { disabled: true, id: "end", label: "End" },
];

const stepOver = (open: readonly string[], position: number, key: string) =>
  keyAction(
    { expandedIds: open, rows: visibleRows(withDisabled, open) },
    position,
    key,
  );

void test("Down and Up skip disabled rows and stop when only disabled rows remain", () => {
  assert.deepEqual(stepOver(["w"], 0, "ArrowDown"), {
    id: "p2",
    kind: "focus",
  });
  assert.deepEqual(stepOver(["w"], 3, "ArrowUp"), { id: "p2", kind: "focus" });
  assert.deepEqual(stepOver(["w"], 2, "ArrowUp"), { id: "w", kind: "focus" });
  assert.equal(stepOver(["w"], 3, "ArrowDown"), undefined);
  assert.equal(stepOver([], 0, "ArrowDown"), undefined);
});

void test("Right enters the first child that takes focus and Left leaves for a parent that does", () => {
  assert.equal(stepOver(["w", "p2"], 2, "ArrowRight"), undefined);
  assert.deepEqual(stepOver(["w", "p1"], 1, "ArrowRight"), {
    id: "s1",
    kind: "focus",
  });
  assert.deepEqual(stepOver(["w", "p1"], 2, "ArrowLeft"), {
    id: "w",
    kind: "focus",
  });
  assert.deepEqual(stepOver(["w", "p2"], 3, "ArrowLeft"), {
    id: "p2",
    kind: "focus",
  });
});

void test("other keys and an unknown row do nothing", () => {
  assert.equal(act(["a"], 0, "Enter"), undefined);
  assert.equal(act(["a"], 0, "x"), undefined);
  assert.equal(act(["a"], 9, "ArrowDown"), undefined);
});
