import { readFileSync } from "node:fs";

import { nearestRank, summarize } from "../statistics/index.mjs";

/**
 * The `maia.dx-report/v1` report: the five ship-velocity metrics of one
 * commit (docs/contributing/development.mdx#track-ship-velocity). An unmeasured metric
 * says so and why, and is never recorded as 0 or left out.
 *
 * @typedef {"flakyCiReruns" | "localLoop" | "mergeToCanary" | "prCiTime" | "updateFailures"} MetricName
 * @typedef {Readonly<{ unit: string; values: Readonly<Record<string, number>> }>} MetricRule
 * @typedef {Readonly<{ command: string; sha: string; window: string }>} Provenance
 * @typedef {Readonly<{ values: Readonly<Record<string, number>> } | { reason: string; status: "unmeasured" }>} Outcome
 * @typedef {Provenance & Outcome & Readonly<{ unit: string }>} Metric
 * @typedef {Readonly<{ acceptedExceptions: ReadonlyArray<Readonly<{ metric: string; reference: string }>>; label: string; metrics: Readonly<Record<string, Metric>>; phaseExit: boolean; recordedOn: string; schema: "maia.dx-report/v1" }>} Report
 */

const reportSchemaVersion = "maia.dx-report/v1";

const timing = 0.1;

/**
 * The five metrics, lower is better for all: the unit and, per number, the
 * share of the reference it may rise by before it regresses (10% for noisy
 * timing, none for a count).
 * @type {Readonly<Record<MetricName, MetricRule>>}
 */
export const metricTable = Object.freeze({
  flakyCiReruns: { unit: "runs", values: { runs: 0 } },
  localLoop: { unit: "seconds", values: { median: timing } },
  mergeToCanary: { unit: "minutes", values: { median: timing } },
  prCiTime: { unit: "minutes", values: { median: timing, p90: timing } },
  updateFailures: {
    unit: "count",
    values: { failedOrRolledBack: 0, sessionsDropped: 0 },
  },
});

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === "string" && value.trim() !== "";

/** @param {string} name @param {unknown} candidate @param {MetricRule} rule */
const metricProblems = (name, candidate, rule) => {
  if (!isRecord(candidate)) return [`${name}: the metric is missing`];
  const { command, reason, sha, status, unit, values, window } = candidate;
  const numbers = Object.keys(rule.values);
  const hasOutcome =
    status === undefined
      ? isRecord(values) && numbers.every((key) => Number.isFinite(values[key]))
      : status === "unmeasured" && isText(reason);
  return [
    ...(isText(command) ? [] : [`${name}: command is missing`]),
    ...(isText(window) ? [] : [`${name}: window is missing`]),
    ...(typeof sha === "string" && /^[0-9a-f]{40}$/u.test(sha)
      ? []
      : [`${name}: sha must be a 40-character commit hash`]),
    ...(unit === rule.unit ? [] : [`${name}: unit must be ${rule.unit}`]),
    ...(hasOutcome
      ? []
      : [
          `${name}: needs ${numbers.join(" and ")}, or unmeasured and a reason`,
        ]),
  ];
};

/** @param {unknown} exception */
const isException = (exception) =>
  isRecord(exception) &&
  typeof exception.metric === "string" &&
  Object.hasOwn(metricTable, exception.metric) &&
  isText(exception.reference);

/** @param {unknown} report @returns {ReadonlyArray<string>} */
const reportProblems = (report) => {
  if (!isRecord(report)) return ["the report is not a JSON object"];
  const { acceptedExceptions, label, metrics, phaseExit, recordedOn, schema } =
    report;
  return [
    ...(schema === reportSchemaVersion &&
    isText(label) &&
    isText(recordedOn) &&
    typeof phaseExit === "boolean"
      ? []
      : [`needs schema ${reportSchemaVersion}, label, recordedOn, phaseExit`]),
    ...(Array.isArray(acceptedExceptions) &&
    acceptedExceptions.every(isException)
      ? []
      : ["each acceptedExceptions entry needs a metric and a reference"]),
    ...Object.entries(metricTable).flatMap(([name, rule]) =>
      metricProblems(name, isRecord(metrics) ? metrics[name] : undefined, rule),
    ),
  ];
};

/** Reads JSON from a file, or from standard input for `-`. @param {string} path @returns {unknown} */
export const readJson = (path) => {
  try {
    return /** @type {unknown} */ (
      JSON.parse(readFileSync(path === "-" ? 0 : path, "utf8"))
    );
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${String(error)}`, { cause: error });
  }
};

/** @param {unknown} report @param {string} source @returns {Report} */
const validated = (report, source) => {
  const problems = reportProblems(report);
  if (problems.length > 0) {
    throw new Error(`Invalid report ${source}:\n- ${problems.join("\n- ")}`);
  }
  return /** @type {Report} */ (report);
};

/** Reads a report; a missing, unreadable or invalid file throws. @param {string} path */
export const readReport = (path) => validated(readJson(path), path);

/** @param {MetricName} name @param {Provenance & Outcome} parts @returns {Metric} */
const metric = (name, parts) => ({ unit: metricTable[name].unit, ...parts });

/** @param {MetricName} name @param {string} sha */
const pending = (name, sha) =>
  metric(name, {
    command: "none yet",
    reason: "Not measured yet.",
    sha,
    status: "unmeasured",
    window: "not started",
  });

// Exempt: the description check passes on rerun after a description edit, by design.
const descriptionCheckJob = "Growth, secrets, file size and subject";
// Exempt: `CI result` aggregates the other jobs and fails when any of them did.
const resultJob = "CI result";

/** @param {unknown} jobs @returns {jobs is ReadonlyArray<string>} */
const isJobList = (jobs) =>
  Array.isArray(jobs) && jobs.every((job) => typeof job === "string");

/** @param {unknown} run */
const parseRun = (run) => {
  const { attempt, conclusion, createdAt, earlierFailedJobs, updatedAt } =
    isRecord(run) ? run : {};
  const minutes =
    (Date.parse(String(updatedAt)) - Date.parse(String(createdAt))) / 60_000;
  if (typeof attempt !== "number" || !(minutes >= 0)) {
    throw new TypeError("A run needs attempt, createdAt and updatedAt.");
  }
  if (earlierFailedJobs !== undefined && !isJobList(earlierFailedJobs)) {
    throw new TypeError("A run's earlierFailedJobs must be job names.");
  }
  // Without the field every later attempt counts, so old input overcounts.
  const flaky =
    attempt > 1 &&
    (earlierFailedJobs === undefined ||
      earlierFailedJobs.some(
        (job) => job !== descriptionCheckJob && job !== resultJob,
      ));
  return { conclusion, flaky, minutes };
};

/**
 * CI time (creation to last update) and flaky reruns (a later attempt after
 * a failed job other than the description check and `CI result`) of the
 * successful runs in the window.
 * @param {ReadonlyArray<unknown>} runs @param {string} window @param {string} sha
 */
const ciMetrics = (runs, window, sha) => {
  const successful = runs
    .map(parseRun)
    .filter(({ conclusion }) => conclusion === "success");
  if (successful.length === 0) {
    throw new RangeError("No successful pull request run in the window.");
  }
  const minutes = successful
    .map((run) => run.minutes)
    .toSorted((left, right) => left - right);
  const provenance = {
    command: `gh run list --workflow ci.yml --event pull_request --created ${window} --limit 500 --json attempt,conclusion,createdAt,databaseId,updatedAt`,
    sha,
    window: `created ${window}; ${String(successful.length)} successful of ${String(runs.length)} runs`,
  };
  const reruns = successful.filter((run) => run.flaky).length;
  const median = Math.round(summarize(minutes).median * 10) / 10;
  return {
    flakyCiReruns: metric("flakyCiReruns", {
      ...provenance,
      command: `${provenance.command}; each run with attempt > 1 gets earlierFailedJobs, the names of the jobs with conclusion failure in gh api repos/<owner>/<repo>/actions/runs/<databaseId>/attempts/<n>/jobs for every earlier attempt n`,
      values: { runs: reruns },
    }),
    prCiTime: metric("prCiTime", {
      ...provenance,
      values: { median, p90: Math.round(nearestRank(minutes, 0.9) * 10) / 10 },
    }),
  };
};

/** @param {ReadonlyArray<number>} seconds @param {string | undefined} changeSet @param {string} sha */
const localLoop = (seconds, changeSet, sha) => {
  if (seconds.length === 0) return pending("localLoop", sha);
  if (!isText(changeSet) || seconds.some((value) => !(value > 0))) {
    throw new TypeError(
      "Gate durations are positive seconds with a change set.",
    );
  }
  return metric("localLoop", {
    command: "pnpm check:changed",
    sha,
    values: { median: Math.round(summarize(seconds).median) },
    window: `${changeSet}; gate runs in seconds: ${seconds.join(", ")}`,
  });
};

/**
 * Builds a report from `gh run list` JSON (metrics 2 and 4) and recorded gate
 * durations (metric 3); metrics 1 and 5 stay unmeasured until recorded.
 * @param {Readonly<{ changeSet?: string | undefined; date: string; gateSeconds: ReadonlyArray<number>; label: string; phaseExit: boolean; runs: unknown; sha: string; window: string }>} options
 * @returns {Report}
 */
export const collectReport = (options) => {
  const { changeSet, date, gateSeconds, label, phaseExit, runs, sha, window } =
    options;
  if (!Array.isArray(runs)) {
    throw new TypeError("The runs must be the JSON array of gh run list.");
  }
  const ci = ciMetrics(runs, window, sha);
  return validated(
    {
      acceptedExceptions: [],
      label,
      metrics: {
        flakyCiReruns: ci.flakyCiReruns,
        localLoop: localLoop(gateSeconds, changeSet, sha),
        mergeToCanary: pending("mergeToCanary", sha),
        prCiTime: ci.prCiTime,
        updateFailures: pending("updateFailures", sha),
      },
      phaseExit,
      recordedOn: date,
      schema: reportSchemaVersion,
    },
    "collected",
  );
};
