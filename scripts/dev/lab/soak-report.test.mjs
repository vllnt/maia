import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  describeReport,
  exitAlerts,
  faultAlerts,
  growthAlerts,
  nodeReport,
  parseLines,
  readRun,
  reclassify,
  reportOf,
  segmentsOf,
  spanOf,
  turnAlerts,
  worktreeAlerts,
} from "./soak-report.mjs";

const mebibyte = 1024 * 1024;

/** @param {Partial<import("./soak-report.mjs").RunFiles>} files @returns {import("./soak-report.mjs").RunFiles} */
const runFiles = (files) => ({
  actions: [],
  alerts: [],
  faults: [],
  health: [],
  manifest: { options: { growthSamples: 4 }, schemaVersion: 2 },
  turns: [],
  ...files,
});

void test("reads NDJSON lines and drops a line a run is still writing", () => {
  assert.deepEqual(parseLines('{"a":1}\n\n[2]\n{"b":\n{"c":3}'), [
    { a: 1 },
    { c: 3 },
  ]);
});

void test("classifies a recorded call again under the allow-list", () => {
  assert.equal(reclassify({ code: "saturated", exit: 1 }), "refusal");
  assert.equal(
    reclassify({ code: "configuration_invalid", exit: 1 }),
    "failure",
  );
  assert.equal(reclassify({ exit: 0 }), "ok");
  assert.equal(reclassify({ code: "x", exit: 1, outcome: "fault" }), "fault");
});

void test("cuts a Node's samples where its process changed and spans a metric", () => {
  const samples = [{ pid: 1 }, { pid: 1 }, { pid: 2 }, { pid: 1 }];
  assert.deepEqual(
    segmentsOf(samples).map((segment) => segment.length),
    [2, 1, 1],
  );
  assert.deepEqual(spanOf([{ fds: 3 }, { fds: 9 }, { fds: 5 }], "fds"), {
    first: 3,
    last: 5,
    peak: 9,
  });
  assert.equal(spanOf([{}], "fds"), undefined);
});

void test("a Node's report leaves out the soak's own calls and reads old runs", () => {
  const files = runFiles({
    actions: [
      { action: "create", exit: 0, ms: 10, node: "1" },
      { action: "create", code: "saturated", exit: 1, ms: 20, node: "1" },
      { action: "create", code: "boom", exit: 1, ms: 30, node: "1" },
      { action: "sample", exit: 1, ms: 99, node: "1" },
    ],
    health: [{ dbBytes: 2, node: "1", pid: 5, walBytes: 3 }],
  });
  const report = nodeReport(files, "1");
  assert.deepEqual(report.actions.failures, { boom: 1 });
  assert.deepEqual(report.actions.refusals, { saturated: 1 });
  assert.equal(report.actions.count, 3);
  assert.deepEqual(report.spans.dbWalBytes, { first: 5, last: 5, peak: 5 });
  assert.equal(report.turnEnds, undefined);
});

void test("growth counts within one process, never across a restart", () => {
  const rising = [1, 2, 3, 4].map((step) => ({
    pid: 7,
    rssBytes: step * 100 * mebibyte,
  }));
  assert.deepEqual(
    growthAlerts(rising, { node: "1", samples: 4 }).map(({ kind }) => kind),
    ["growth"],
  );
  const restarted = rising.map((sample, index) => ({ ...sample, pid: index }));
  assert.deepEqual(growthAlerts(restarted, { node: "1", samples: 4 }), []);
});

void test("a pid a fault started is planned; one after a crash recovery is not", () => {
  const samples = [{ pid: 1 }, { pid: 2 }, { pid: 3 }];
  const faults = [
    { kind: "restart", newPid: 2 },
    { kind: "crash-recovery", newPid: 3 },
  ];
  assert.deepEqual(
    exitAlerts(samples, { faults, node: "1" }).map(({ severity }) => severity),
    ["info", "error"],
  );
});

void test("a fault without a ready Node or a success raises, unless the run ended first", () => {
  const t = "2026-01-01T00:00:00.000Z";
  const at = Date.parse(t);
  const faults = [
    { kind: "restart", node: "2", readyMilliseconds: 700, t },
    { kind: "kill", node: "3", skipped: "an earlier update build failed", t },
    { exit: 1, kind: "update", t },
  ];
  assert.deepEqual(
    faultAlerts(faults, at + 3_600_000).map(({ kind }) => kind),
    ["fault-no-success"],
  );
  assert.deepEqual(faultAlerts(faults, at + 1000), []);
});

void test("worktrees and turns raise from the fields a schema 2 run records", () => {
  const samples = [
    { t: "a", worktreeAllowance: 3, worktrees: 3 },
    { t: "b", worktreeAllowance: 3, worktrees: 5 },
    { t: "c", worktrees: 9 },
  ];
  assert.deepEqual(
    worktreeAlerts(samples, "1").map(({ excess }) => excess),
    [2],
  );
  const turns = [
    { node: "1", state: "completed" },
    { excused: true, node: "1", state: "outcome-unknown" },
    { excused: false, node: "2", state: "failed" },
  ];
  assert.deepEqual(
    turnAlerts(turns).map(({ kind, node }) => `${node} ${kind}`),
    ["2 turn-failed"],
  );
});

void test("an old run drops its recorded stuck-turn alerts and says what it lacks", () => {
  const files = runFiles({
    actions: [{ action: "list", exit: 0, ms: 5, node: "1", t: "x" }],
    alerts: [
      { kind: "stuck-turn", node: "1", severity: "warn" },
      { kind: "orphan", node: "*", severity: "error" },
      { kind: "growth", node: "1", severity: "warn" },
    ],
    manifest: { schemaVersion: 1 },
  });
  const report = reportOf(files);
  assert.deepEqual(
    report.alerts.map(({ kind }) => kind),
    ["orphan"],
  );
  assert.equal(report.notes.length, 1);
  assert.match(describeReport(report), /Node 1 turn ends: unknown/u);
});

void test("reads a run folder with files missing, and refuses a folder that is no run", () => {
  const directory = mkdtempSync(join(tmpdir(), "maia-soak-report-"));
  try {
    assert.throws(() => readRun(directory), /no actions\.ndjson/u);
    writeFileSync(join(directory, "actions.ndjson"), '{"node":"1"}\n');
    writeFileSync(
      join(directory, "manifest.json"),
      '{\n  "schemaVersion": 2\n}\n',
    );
    const files = readRun(directory);
    assert.equal(files.actions.length, 1);
    assert.equal(files.health.length, 0);
    assert.equal(files.manifest.schemaVersion, 2);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});
