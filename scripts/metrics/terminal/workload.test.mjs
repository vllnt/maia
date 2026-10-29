import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { stripVTControlCharacters as visible } from "node:util";

import {
  frame,
  logLine,
  markerOf,
  scrollbackLine,
  workloadLine,
} from "./workload.mjs";

void test("prints the same deterministic lines for every tool", () => {
  assert.equal(markerOf("R"), "@@R@@");
  assert.equal(visible(logLine(4)).length, 101);
  assert.equal(visible(logLine(5)).length, 101);
  assert.ok(logLine(4).startsWith("\u001B[38;5;20m00000004 "));
  assert.equal(logLine(5), visible(logLine(5)));
  assert.equal(scrollbackLine(12).length, 101);
  assert.match(scrollbackLine(12), /^L000012 /u);
  assert.equal(scrollbackLine(3), scrollbackLine(3));
});

void test("draws a full frame inside a synchronized update in both color modes", () => {
  const drawn = frame({ columns: 20, index: 1, rows: 3 });
  assert.ok(drawn.startsWith("\u001B[?2026h\u001B[H"));
  assert.ok(drawn.endsWith("\u001B[?2026l"));
  assert.ok(drawn.includes("\u001B[38;5;"));
  assert.ok(drawn.includes("\u001B[38;2;"));
  const rows = visible(drawn).split("\r\n");
  assert.deepEqual(
    rows.map((row) => row.length),
    [20, 20, 20],
  );
  assert.notEqual(frame({ columns: 20, index: 2, rows: 3 }), drawn);
});

void test("types a workload as plain words and refuses one that needs quoting", () => {
  const line = workloadLine(["print", "4096"]);
  assert.ok(line.startsWith(`${process.execPath} `));
  assert.ok(line.endsWith("workload.mjs print 4096"));
  assert.throws(() => workloadLine(["marker", "a b"]), /needs quoting/u);
  assert.throws(() => workloadLine(["marker", "$(id)"]), /needs quoting/u);
});
