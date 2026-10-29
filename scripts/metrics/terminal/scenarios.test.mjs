import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import {
  conditions,
  drawnAfter,
  measureWindow,
  planFor,
  scenarios,
  withPanes,
} from "./scenarios.mjs";

void test("runs every scenario of the slice under the same conditions", () => {
  assert.deepEqual(conditions, {
    columns: 200,
    rows: 50,
    scrollback: 100_000,
    shell: "/bin/sh",
  });
  assert.deepEqual(
    scenarios.map(({ name }) => name),
    [
      "idle-1",
      "idle-10",
      "idle-50",
      "print-visible",
      "print-hidden",
      "redraw-4",
      "scrollback",
      "echo",
      "attach-10",
    ],
  );
});

void test("a pane's cost is the terminal's over the scenario's panes (D-177)", () => {
  assert.deepEqual(
    scenarios.map(({ name, panes }) => [name, panes]),
    [
      ["idle-1", 1],
      ["idle-10", 10],
      ["idle-50", 50],
      ["print-visible", 1],
      ["print-hidden", 2],
      ["redraw-4", 4],
      ["scrollback", 1],
      ["echo", undefined],
      ["attach-10", undefined],
    ],
  );
  const usage = {
    ["terminal.cpu.ms"]: 40,
    ["terminal.disk.bytes"]: 0,
    ["terminal.memory.bytes"]: 8192,
  };
  assert.deepEqual(withPanes(usage, 4), {
    ...usage,
    ["terminal.pane.cpu.ms"]: 10,
    ["terminal.pane.disk.bytes"]: 0,
    ["terminal.pane.memory.bytes"]: 2048,
  });
});

void test("keeps the full sizes and shrinks only the quick plan", () => {
  const full = planFor(false);
  const quick = planFor(true);
  assert.equal(full.printBytes, 100 * 1024 * 1024);
  assert.equal(full.scrollbackLines, conditions.scrollback);
  assert.equal(quick.quick, true);
  assert.ok(quick.window < full.window && quick.printBytes < full.printBytes);
});

void test("a client that fails while the action runs fails the scenario, not the run", async () => {
  const client = {
    close: () => Promise.resolve(),
    waitFor: () => Promise.reject(new Error("the client exited (1)")),
    write: () => 0,
  };
  await assert.rejects(
    drawnAfter(client, ["@@R@@"], () => sleep(20)),
    /client exited/u,
  );
});

void test("ends a window with no settle time when it asks for none", async () => {
  // No process carries the marker, so the window ends in an error, at once.
  const selection = { executables: ["sh"], marker: "maia-no-such-marker" };
  const plan = { ...planFor(true), settle: 60_000 };
  const started = performance.now();
  await assert.rejects(
    measureWindow(selection, plan, {
      done: (elapsed) => elapsed >= 250,
      settle: 0,
    }),
    /No process of the tool/u,
  );
  assert.ok(performance.now() - started < 10_000);
});
