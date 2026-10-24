import assert from "node:assert/strict";
import test from "node:test";

import { frameLines, plainLines } from "./frame.js";

const STATUS = "Maia dashboard | profile: default";
const TREE = "The Tree arrives in a later version.";

void test("prints the status line then the Tree notice for --plain", () => {
  assert.deepEqual(plainLines("default"), [STATUS, TREE]);
});

void test("draws the status line with the quit key, then the Tree notice", () => {
  assert.deepEqual(frameLines("default", { columns: 80, rows: 24 }), [
    `${STATUS} | q quits`,
    TREE,
  ]);
  assert.deepEqual(frameLines("default", { columns: 200, rows: 60 }), [
    `${STATUS} | q quits`,
    TREE,
  ]);
});

void test("says what size it needs when the terminal is smaller than 80x24", () => {
  const needs = "Maia dashboard needs a terminal of 80x24 or more; this one is";
  assert.deepEqual(frameLines("default", { columns: 79, rows: 24 }), [
    `${needs} 79x24.`,
  ]);
  assert.deepEqual(frameLines("default", { columns: 80, rows: 23 }), [
    `${needs} 80x23.`,
  ]);
  assert.deepEqual(frameLines("default", { columns: 1, rows: 1 }), [
    `${needs} 1x1.`,
  ]);
});

void test("shows a profile name with no control characters", () => {
  const hostile = "work\u001B[2J\nspoof";
  [plainLines(hostile), frameLines(hostile, { columns: 80, rows: 24 })].forEach(
    (lines) => {
      assert.equal(lines.join("\n").includes("\u001B"), false);
      assert.equal(lines.length, 2);
    },
  );
});
