import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { URL } from "node:url";

import { collectReport, readReport } from "./report.mjs";

// Thirteen runs: eleven successful, 4 to 14 minutes, one of them on its
// second attempt, plus a failed and a cancelled one.
const runs = /** @type {unknown} */ (
  JSON.parse(
    readFileSync(new URL("../fixtures/runs.json", import.meta.url), "utf8"),
  )
);
const options = {
  changeSet: undefined,
  date: "2026-11-18",
  gateSeconds: /** @type {ReadonlyArray<number>} */ ([]),
  label: "fixture",
  phaseExit: false,
  runs,
  sha: "a".repeat(40),
  window: "2026-11-11..2026-11-18",
};
const directory = mkdtempSync(join(tmpdir(), "dx-report-"));
after(() => {
  rmSync(directory, { force: true, recursive: true });
});

/** @param {import("./report.mjs").Report} report @param {string} name */
const metricOf = (report, name) => {
  const metric = report.metrics[name];
  assert.ok(metric, name);
  return metric;
};

/** @param {import("./report.mjs").Report} report @param {string} name */
const valuesOf = (report, name) => {
  const metric = metricOf(report, name);
  return "values" in metric ? metric.values : undefined;
};

void test("collect computes the median and p90 CI time and the reruns from run list JSON", () => {
  const report = collectReport(options);
  assert.deepEqual(valuesOf(report, "prCiTime"), { median: 9, p90: 13 });
  assert.deepEqual(valuesOf(report, "flakyCiReruns"), { runs: 1 });
  const ci = metricOf(report, "prCiTime");
  assert.equal(ci.unit, "minutes");
  assert.match(
    ci.command,
    /^gh run list .*--created 2026-11-11\.\.2026-11-18 /u,
  );
  assert.match(ci.window, /11 successful of 13 runs/u);
  assert.equal(ci.sha, "a".repeat(40));
});

void test("collect times a run from creation to last update, to a tenth of a minute", () => {
  const run = {
    attempt: 1,
    conclusion: "success",
    createdAt: "2026-11-14T10:00:00Z",
    updatedAt: "2026-11-14T10:09:54Z",
  };
  const report = collectReport({ ...options, runs: [run] });
  assert.deepEqual(valuesOf(report, "prCiTime"), { median: 9.9, p90: 9.9 });
  assert.deepEqual(valuesOf(report, "flakyCiReruns"), { runs: 0 });
});

/** @param {number} attempt @param {unknown} [earlierFailedJobs] */
const rerunOf = (attempt, earlierFailedJobs) => ({
  attempt,
  conclusion: "success",
  createdAt: "2026-11-14T10:00:00Z",
  ...(earlierFailedJobs === undefined ? {} : { earlierFailedJobs }),
  updatedAt: "2026-11-14T10:09:00Z",
});

/** @param {ReadonlyArray<unknown>} reruns */
const rerunsOf = (reruns) =>
  valuesOf(collectReport({ ...options, runs: reruns }), "flakyCiReruns");

const descriptionCheck = "Growth, secrets, file size and subject";
const testJob = "Package tests (node 1/2)";

void test("collect counts a rerun as flaky only when a job other than the description check or CI result failed before it", () => {
  /** @type {ReadonlyArray<readonly [unknown, number, number]>} */
  const cases = [
    [undefined, 2, 1],
    [[descriptionCheck], 2, 0],
    [["CI result"], 2, 0],
    [[descriptionCheck, "CI result"], 2, 0],
    [[], 2, 0],
    [[testJob], 2, 1],
    [[testJob, descriptionCheck], 2, 1],
    [[testJob], 1, 0],
  ];
  cases.forEach(([earlierFailedJobs, attempt, runs]) => {
    assert.deepEqual(
      rerunsOf([rerunOf(attempt, earlierFailedJobs)]),
      { runs },
      JSON.stringify({ attempt, earlierFailedJobs }),
    );
  });
  assert.match(
    metricOf(collectReport(options), "flakyCiReruns").command,
    /earlierFailedJobs.*attempts\/<n>\/jobs/u,
  );
});

void test("collect refuses earlierFailedJobs that is not an array of job names", () => {
  [testJob, [1], [testJob, undefined], {}].forEach((earlierFailedJobs) => {
    assert.throws(
      () => rerunsOf([rerunOf(2, earlierFailedJobs)]),
      /earlierFailedJobs/u,
      JSON.stringify(earlierFailedJobs),
    );
  });
});

void test("collect takes the local loop from recorded gate durations", () => {
  const changeSet = "docs and tooling";
  const report = collectReport({
    ...options,
    changeSet,
    gateSeconds: [2792, 2356],
  });
  assert.deepEqual(valuesOf(report, "localLoop"), { median: 2574 });
  assert.match(
    metricOf(report, "localLoop").window,
    /docs and tooling.*2792, 2356/u,
  );
  const unrecorded = metricOf(collectReport(options), "localLoop");
  assert.ok("status" in unrecorded && unrecorded.status === "unmeasured");
  assert.throws(
    () => collectReport({ ...options, gateSeconds: [2792] }),
    TypeError,
  );
  assert.throws(
    () => collectReport({ ...options, changeSet, gateSeconds: [0] }),
    TypeError,
  );
});

void test("collect leaves the canary and update metrics unmeasured with a reason, never 0", () => {
  const report = collectReport(options);
  ["mergeToCanary", "updateFailures"].forEach((name) => {
    const metric = metricOf(report, name);
    assert.ok("status" in metric && metric.status === "unmeasured", name);
    assert.ok("reason" in metric && metric.reason.length > 0, name);
    assert.equal(valuesOf(report, name), undefined, name);
  });
});

void test("collect refuses a window without a successful run and malformed run lists", () => {
  assert.throws(
    () => collectReport({ ...options, runs: [] }),
    /No successful/u,
  );
  assert.throws(() => collectReport({ ...options, runs: {} }), TypeError);
  assert.throws(
    () => collectReport({ ...options, runs: [{ conclusion: "success" }] }),
    TypeError,
  );
  assert.throws(
    () => collectReport({ ...options, sha: "7ec0d099" }),
    /sha must be a 40-character commit hash/u,
  );
});

/** @param {import("./report.mjs").Report} report */
const brokenReports = (report) => {
  /** @param {Record<string, unknown>} changes */
  const broken = (changes) => ({
    ...report,
    metrics: {
      ...report.metrics,
      prCiTime: { ...report.metrics.prCiTime, ...changes },
    },
  });
  const sha = "prCiTime: sha must be a 40-character commit hash";
  const numbers = "prCiTime: needs median and p90";
  return /** @type {const} */ ([
    [
      { ...report, metrics: { ...report.metrics, prCiTime: undefined } },
      "prCiTime: the metric is missing",
    ],
    [broken({ command: undefined }), "prCiTime: command is missing"],
    [broken({ window: " " }), "prCiTime: window is missing"],
    [broken({ sha: undefined }), sha],
    [broken({ sha: "7ec0d099" }), sha],
    [broken({ unit: "seconds" }), "prCiTime: unit must be minutes"],
    [broken({ values: { median: 9 } }), numbers],
    [broken({ status: "unmeasured", values: undefined }), numbers],
  ]);
};

void test("check fails when a metric, its command, its window or its SHA is missing", () => {
  brokenReports(collectReport(options)).forEach(
    ([candidate, message], index) => {
      const path = join(directory, `broken-${String(index)}.json`);
      writeFileSync(path, JSON.stringify(candidate));
      assert.throws(() => readReport(path), {
        message: new RegExp(message, "u"),
      });
    },
  );
});

void test("check accepts a collected report and refuses a missing or unreadable file", () => {
  const report = collectReport(options);
  const path = join(directory, "report.json");
  writeFileSync(path, JSON.stringify(report));
  assert.deepEqual(readReport(path), report);
  assert.throws(
    () => readReport(join(directory, "absent.json")),
    /Cannot read/u,
  );
  writeFileSync(path, "{not json");
  assert.throws(() => readReport(path), /Cannot read/u);
});
