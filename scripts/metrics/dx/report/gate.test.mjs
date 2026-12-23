import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";

import { gateReport } from "./gate.mjs";
import { collectReport } from "./report.mjs";

/** @typedef {import("./report.mjs").Report} Report */

const runs = /** @type {unknown} */ (
  JSON.parse(
    readFileSync(new URL("../fixtures/runs.json", import.meta.url), "utf8"),
  )
);
// CI median 9 and p90 13 minutes, no reruns beyond one; the canary and update
// metrics unmeasured.
const baseline = collectReport({
  changeSet: "fixture",
  date: "2026-11-18",
  gateSeconds: [2400],
  label: "baseline",
  phaseExit: false,
  runs,
  sha: "a".repeat(40),
  window: "2026-11-11..2026-11-18",
});
const reference = "https://example.test/issues/1#issuecomment-2";

/** @param {Report} report @param {string} name */
const metricOf = (report, name) => {
  const metric = report.metrics[name];
  assert.ok(metric, name);
  return metric;
};

/** @param {string} name @param {Record<string, number>} values @param {Partial<Report>} [changes] @returns {Report} */
const measured = (name, values, changes = {}) => {
  const { command, sha, unit, window } = metricOf(baseline, name);
  return {
    ...baseline,
    ...changes,
    metrics: {
      ...baseline.metrics,
      [name]: { command, sha, unit, values, window },
    },
  };
};

/** The same report with the local loop time not recorded. @param {Report} report @returns {Report} */
const withoutLoopTime = (report) =>
  /** @type {Report} */ ({
    ...report,
    metrics: {
      ...report.metrics,
      localLoop: {
        ...metricOf(report, "localLoop"),
        reason: "not timed",
        status: "unmeasured",
      },
    },
  });

void test("a report equal to its baseline passes, unmeasured against unmeasured included", () => {
  const { failures, table } = gateReport(baseline, baseline);
  assert.deepEqual(failures, []);
  assert.match(
    table,
    /mergeToCanary\.median\s+same\s+unmeasured -> unmeasured minutes/u,
  );
  assert.match(table, /prCiTime\.p90\s+same\s+13 -> 13 minutes/u);
});

void test("a planted regression fails and names the metric", () => {
  const { failures } = gateReport(
    measured("prCiTime", { median: 9, p90: 20 }),
    baseline,
  );
  assert.deepEqual(failures, ["prCiTime.p90 regressed"]);
});

void test("timing tolerates a rise of 10% and a count tolerates none", () => {
  assert.deepEqual(
    gateReport(measured("prCiTime", { median: 9.9, p90: 14.3 }), baseline)
      .failures,
    [],
  );
  assert.deepEqual(
    gateReport(measured("prCiTime", { median: 10, p90: 13 }), baseline)
      .failures,
    ["prCiTime.median regressed"],
  );
  assert.deepEqual(
    gateReport(measured("flakyCiReruns", { runs: 2 }), baseline).failures,
    ["flakyCiReruns.runs regressed"],
  );
});

void test("a regression passes only when the report accepts that metric with a reference", () => {
  const worse = { median: 9, p90: 20 };
  const accepted = measured("prCiTime", worse, {
    acceptedExceptions: [{ metric: "prCiTime", reference }],
  });
  const { failures, table } = gateReport(accepted, baseline);
  assert.deepEqual(failures, []);
  assert.match(
    table,
    new RegExp(`prCiTime\\.p90\\s+regressed.*\\(${reference}\\)`, "u"),
  );
  const other = measured("prCiTime", worse, {
    acceptedExceptions: [{ metric: "localLoop", reference }],
  });
  assert.deepEqual(gateReport(other, baseline).failures, [
    "prCiTime.p90 regressed",
  ]);
});

void test("a measured number that is unmeasured now regresses", () => {
  const dropped = {
    ...baseline,
    metrics: {
      ...baseline.metrics,
      prCiTime: {
        ...metricOf(baseline, "prCiTime"),
        reason: "lost",
        status: "unmeasured",
      },
    },
  };
  const { failures } = gateReport(/** @type {Report} */ (dropped), baseline);
  assert.deepEqual(failures, [
    "prCiTime.median regressed",
    "prCiTime.p90 regressed",
  ]);
});

void test("a phase-exit report that improves no metric fails", () => {
  const phaseExit = { ...baseline, phaseExit: true };
  const { failures } = gateReport(phaseExit, baseline);
  assert.deepEqual(failures, [
    "a phase-exit report must improve at least one metric",
  ]);
  const withinNoise = measured(
    "prCiTime",
    { median: 8.5, p90: 12.5 },
    { phaseExit: true },
  );
  assert.equal(gateReport(withinNoise, baseline).failures.length, 1);
});

void test("a first measurement is new, not an improvement", () => {
  const canary = measured("mergeToCanary", { median: 30 }, { phaseExit: true });
  const { failures, table } = gateReport(canary, baseline);
  assert.match(
    table,
    /mergeToCanary\.median\s+new\s+unmeasured -> 30 minutes/u,
  );
  assert.deepEqual(failures, [
    "a phase-exit report must improve at least one metric",
  ]);
});

void test("a phase-exit report that improves a metric passes", () => {
  const faster = measured(
    "prCiTime",
    { median: 9, p90: 9 },
    { phaseExit: true },
  );
  const { failures, table } = gateReport(faster, baseline);
  assert.deepEqual(failures, []);
  assert.match(table, /prCiTime\.p90\s+improved\s+13 -> 9 minutes/u);
});

void test("a phase-exit report without a measured loop time fails and names it", () => {
  const unmeasured =
    "localLoop.median is unmeasured in a phase-exit report: collect the report with --loop-times from git log -z --format=%B <last phase exit>..<sha>, the Loop-Time lines of the merged change sets";
  const faster = measured("prCiTime", { median: 9, p90: 9 });
  const exit = withoutLoopTime({ ...faster, phaseExit: true });
  // Against a baseline that never measured it, nothing regressed and a metric
  // improved: the missing measurement is the one failure.
  assert.deepEqual(gateReport(exit, withoutLoopTime(baseline)).failures, [
    unmeasured,
  ]);
  // An accepted exception excuses the regression, never the measurement.
  const accepted = {
    ...exit,
    acceptedExceptions: [{ metric: "localLoop", reference }],
  };
  assert.deepEqual(gateReport(accepted, baseline).failures, [unmeasured]);
  assert.deepEqual(gateReport(exit, baseline).failures, [
    "localLoop.median regressed: find the slow step in the timings pnpm check:changed prints and speed it up, or name the regression in acceptedExceptions with its tracking issue",
    unmeasured,
  ]);
  // Between phase exits the loop time may stay unrecorded.
  assert.deepEqual(
    gateReport(withoutLoopTime(faster), withoutLoopTime(baseline)).failures,
    [],
  );
});
