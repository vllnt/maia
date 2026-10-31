import assert from "node:assert/strict";
import test from "node:test";

import { footprintLines } from "./footprint.mjs";

const mebibyte = 1024 * 1024;

/** @param {string} scenario @param {Record<string, number>} values */
const rows = (scenario, values) =>
  Object.entries(values).map(([metric, value]) => ({
    metric,
    subject: `tool/${scenario}`,
    value,
  }));

void test("reports each scenario's whole-server total and its cost per pane", () => {
  const lines = footprintLines("tool", [
    ...rows("idle-10", {
      ["terminal.cpu.ms"]: 40,
      ["terminal.disk.bytes"]: 0,
      ["terminal.memory.bytes"]: 20 * mebibyte,
      ["terminal.pane.cpu.ms"]: 4,
      ["terminal.pane.disk.bytes"]: 0,
      ["terminal.pane.memory.bytes"]: 2 * mebibyte,
    }),
    ...rows("echo", { ["terminal.echo.ms"]: 3 }),
  ]);
  assert.deepEqual(lines, [
    "tool idle-10 (idle); total 40.0 ms, 20.0 MiB, 0.0 MiB written; per pane 4.0 ms, 2.0 MiB, 0.0 MiB written",
  ]);
});

void test("marks a scenario that is not idle as loaded and a missing figure with a dash", () => {
  const [line] = footprintLines("tool", [
    ...rows("print-hidden", { ["terminal.cpu.ms"]: 8 }),
    {
      metric: "terminal.memory.bytes",
      reason: "no process",
      status: "unavailable",
      subject: "tool/print-hidden",
    },
  ]);
  assert.match(line ?? "", /\(loaded\); total 8\.0 ms, - MiB, - MiB written/u);
});
