import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { comparisonSchemaVersion, reportComparison } from "./compare.mjs";

/** @typedef {import("./compare.mjs").Comparison} Comparison */

/** @param {string} digit @param {Comparison["head"]["measurements"]} measurements */
const snapshot = (digit, measurements) => ({
  createdAt: "2026-10-02T00:00:00.000Z",
  environment: {
    arch: "x64",
    ci: true,
    cpuCount: 4,
    cpuModel: "runner",
    loadAverage: [0, 0, 0],
    memoryBytes: 1,
    node: "v24.22.1",
    platform: "linux",
  },
  measurements,
  schema: /** @type {const} */ ("maia.metrics/v1"),
  source: { dirty: false, revision: digit.repeat(40) },
  suites: /** @type {const} */ (["size"]),
});

/** @param {"fail" | "unchanged"} verdict @returns {Comparison} */
const comparison = (verdict) => ({
  base: snapshot("a", [{ metric: "cli.standalone.bytes", value: 1 }]),
  head: snapshot("b", [{ metric: "cli.standalone.bytes", value: 2 }]),
  mode: "stored",
  rows: [
    {
      base: 1,
      delta: verdict === "fail" ? 1 : 0,
      head: verdict === "fail" ? 2 : 1,
      key: "cli.standalone.bytes",
      metric: "cli.standalone.bytes",
      verdict,
    },
  ],
});

/** @param {string} root */
const readStored = (root) => {
  const name = `compare-${"a".repeat(12)}-${"b".repeat(12)}.json`;
  /** @type {unknown} */
  const parsed = JSON.parse(
    readFileSync(join(root, ".artifacts/metrics", name), "utf8"),
  );
  return /** @type {{ mode: string; rows: ReadonlyArray<unknown>; schema: string }} */ (
    parsed
  );
};

void test("stores the comparison, writes the job summary and fails on a failing metric", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-compare-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const summary = join(root, "summary.md");
  writeFileSync(summary, "");
  // Without GITHUB_ACTIONS: the annotations would print, and a CI test run
  // would show them as real errors. report.test.mjs covers their text.
  const environment = { ["GITHUB_STEP_SUMMARY"]: summary };
  assert.equal(reportComparison(comparison("fail"), { environment, root }), 1);
  const stored = readStored(root);
  assert.equal(stored.schema, comparisonSchemaVersion);
  assert.equal(stored.mode, "stored");
  assert.equal(stored.rows.length, 1);
  assert.match(
    readFileSync(summary, "utf8"),
    /### Metrics: bbbbbbbbbbbb against aaaaaaaaaaaa/u,
  );
  assert.equal(
    reportComparison(comparison("unchanged"), { environment: {}, root }),
    0,
  );
});
