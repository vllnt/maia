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

const shipSchemaVersion = "maia.ship-result/v1";
// The path the 18 November reports timed, with the process host builder at its real place.
const canaryCommand =
  "local-canary path for a recorded commit, timed from build start to installed: node services/node/scripts/build-linux-process-host.mjs; pnpm --filter @maiaos/node... --filter @maiaos/client-core... --filter @maiaos/cli... build; node scripts/release/npm-packages.mjs prepare --version 0.0.0-canary.1; pnpm --dir <package> pack for the six public packages; node scripts/release/npm-packages.mjs verify; node scripts/release/installed-lifecycle.mjs --version 0.0.0-canary.1 --directory <artifacts> --lifecycle";
const shipCommand =
  "MAIA_NODE_RUN_LINUX_HOST=1 MAIA_NODE_SHIP_RESULT=<file> vitest run src/testing/restart-session.integration.test.ts in services/node, in a delegated cgroup; node scripts/metrics/dx/dx.mjs collect --ship-result <file>";

/** @param {unknown} value */
const isCount = (value) => Number.isInteger(value) && Number(value) >= 0;

/** @param {unknown} value */
const isSeconds = (value) => Number.isFinite(value) && Number(value) >= 0;

/** @param {unknown} value @returns {Record<string, unknown>} */
const recordOf = (value) => (isRecord(value) ? value : {});

/**
 * @typedef {ReadonlyArray<[boolean, string]>} ShipRules what must hold, and the problem when it does not
 * @typedef {{ nodes: number; recordedAt: string; seconds: { build: number; update: number }; sessions: { after: number; before: number; dropped: number }; updates: { failedOrRolledBack: number; updated: number } }} ShipResult
 */

/** @param {Record<string, unknown>} ship @returns {ShipRules} */
const shipCountRules = ({ nodes, sessions, updates }) => {
  const { after, before, dropped } = recordOf(sessions);
  const { failedOrRolledBack, updated } = recordOf(updates);
  return [
    [isCount(nodes) && Number(nodes) >= 2, "needs at least 2 Nodes"],
    [
      [after, before, dropped].every(isCount) &&
        Number(dropped) === Number(before) - Number(after),
      "sessions needs before, after and dropped, with dropped = before - after",
    ],
    [
      Number(before) >= Number(nodes),
      "each Node needs a live Session before the update",
    ],
    [
      isCount(failedOrRolledBack) && isCount(updated),
      "updates needs failedOrRolledBack and updated",
    ],
  ];
};

/**
 * What is wrong with a ship result as the measurement of the commit `sha`: it
 * must be that commit's clean build on at least 2 Nodes, each with a live
 * Session before the update, and its counts must add up.
 * @param {unknown} result @param {string} sha @returns {ReadonlyArray<string>}
 */
const shipProblems = (result, sha) => {
  const ship = recordOf(result);
  const { build, update } = recordOf(ship.seconds);
  /** @type {ShipRules} */
  const rules = [
    [ship.schema === shipSchemaVersion, `needs schema ${shipSchemaVersion}`],
    [ship.commit === sha, `its commit is not --sha ${sha}`],
    [ship.clean === true, "its build had uncommitted changes"],
    [isText(ship.recordedAt), "recordedAt is missing"],
    [isSeconds(build) && isSeconds(update), "seconds needs build and update"],
    ...shipCountRules(ship),
  ];
  return rules.filter(([holds]) => !holds).map(([, problem]) => problem);
};

/** @param {ShipResult} ship */
const shipRun = ({ nodes, recordedAt }) =>
  `1 run recorded ${recordedAt} on ${String(nodes)} local test Nodes`;

/** @param {ShipResult} ship */
const shipReached = ({ nodes, updates }) =>
  `${String(updates.updated)} of ${String(nodes)} Nodes`;

/**
 * Why a canary has no time from build start to installed on Nodes: an input
 * is missing, or a Node did not reach it.
 * @param {ReadonlyArray<number>} seconds @param {ShipResult | undefined} ship
 */
const canaryGap = (seconds, ship) => {
  if (seconds.length === 0) {
    return "No --canary-seconds: nothing timed the documented local-canary path of this commit from build start to installed.";
  }
  if (ship === undefined) {
    return "No --ship-result: no updater run took this build to the Nodes.";
  }
  return ship.updates.updated < ship.nodes
    ? `${shipReached(ship)} reached the canary, so it has no time to installed.`
    : undefined;
};

/**
 * The command and window of metric 1: the local-canary path with each timed
 * run, then the ship run with its updater time. The suite's own build of the
 * process host goes in the window, never in the number.
 * @param {ReadonlyArray<number>} seconds @param {ShipResult | undefined} ship
 */
const canaryProvenance = (seconds, ship) => {
  const timed =
    seconds.length > 0
      ? [
          {
            command: canaryCommand,
            window: `local-canary path runs in seconds: ${seconds.join(", ")}; the two 18 November reports name the process host builder at scripts/release/build-linux-process-host.mjs, another path for the same step`,
          },
        ]
      : [];
  const shipped =
    ship === undefined
      ? []
      : [
          {
            command: shipCommand,
            window: `${shipRun(ship)}: ${String(ship.seconds.update)} s for the updater run, drains included; the ${String(ship.seconds.build)} s the suite took to build the process host are not in the number`,
          },
        ];
  const parts = [...timed, ...shipped];
  return {
    command: parts.map(({ command }) => command).join("; then "),
    window: parts.map(({ window }) => window).join("; "),
  };
};

/**
 * Metric 1, with its Phase 0 meaning (D-368): the median of the timed runs of
 * the documented local-canary path of the commit, from build start to
 * installed, plus the updater run of a ship result whose every Node reached
 * the canary. Without either input the metric stays unmeasured and names the
 * one that is missing.
 * @param {ReadonlyArray<number>} seconds @param {ShipResult | undefined} ship @param {string} sha
 */
const canaryTime = (seconds, ship, sha) => {
  if (seconds.some((value) => !(value > 0))) {
    throw new TypeError("Canary durations are positive seconds.");
  }
  if (seconds.length === 0 && ship === undefined) {
    return pending("mergeToCanary", sha);
  }
  const reason = canaryGap(seconds, ship);
  const outcome =
    reason !== undefined || ship === undefined
      ? { reason: String(reason), status: /** @type {const} */ ("unmeasured") }
      : {
          values: {
            median:
              Math.round(
                (summarize(seconds).median + ship.seconds.update) / 0.6,
              ) / 100,
          },
        };
  return metric("mergeToCanary", {
    ...canaryProvenance(seconds, ship),
    sha,
    ...outcome,
  });
};

/**
 * Metric 5 of a ship result: the updates that failed or rolled back, and the
 * Sessions dropped; pending without a ship result.
 * @param {ShipResult | undefined} ship @param {string} sha
 */
const shipFailures = (ship, sha) => {
  if (ship === undefined) return pending("updateFailures", sha);
  const { sessions, updates } = ship;
  return metric("updateFailures", {
    command: shipCommand,
    sha,
    values: {
      failedOrRolledBack: updates.failedOrRolledBack,
      sessionsDropped: sessions.dropped,
    },
    window: `${shipRun(ship)}: ${shipReached(ship)} updated, ${String(updates.failedOrRolledBack)} failed or rolled back; ${String(sessions.before)} live Sessions before the update, ${String(sessions.after)} kept, ${String(sessions.dropped)} dropped`,
  });
};

/**
 * The ship result of the commit `sha`, read from the result file of the
 * upgrade suite's ship case (`services/node/src/testing/ship-result.ts`).
 * @param {unknown} result @param {string} sha @returns {ShipResult | undefined}
 */
const shipOf = (result, sha) => {
  if (result === undefined) return;
  const problems = shipProblems(result, sha);
  if (problems.length > 0) {
    throw new Error(`Invalid ship result:\n- ${problems.join("\n- ")}`);
  }
  return /** @type {ShipResult} */ (result);
};

/**
 * Builds a report from `gh run list` JSON (metrics 2 and 4), recorded gate
 * durations (metric 3), the upgrade suite's ship result (metric 5) and, with
 * it, the timed runs of the local-canary path (metric 1). A metric without
 * its input stays unmeasured until recorded.
 * @param {Readonly<{ canarySeconds?: ReadonlyArray<number>; changeSet?: string | undefined; date: string; gateSeconds: ReadonlyArray<number>; label: string; phaseExit: boolean; runs: unknown; sha: string; shipResult?: unknown; window: string }>} options
 * @returns {Report}
 */
export const collectReport = (options) => {
  const { changeSet, date, gateSeconds, label, phaseExit, runs, sha, window } =
    options;
  const { canarySeconds = [], shipResult } = options;
  if (!Array.isArray(runs)) {
    throw new TypeError("The runs must be the JSON array of gh run list.");
  }
  const ci = ciMetrics(runs, window, sha);
  const ship = shipOf(shipResult, sha);
  return validated(
    {
      acceptedExceptions: [],
      label,
      metrics: {
        flakyCiReruns: ci.flakyCiReruns,
        localLoop: localLoop(gateSeconds, changeSet, sha),
        mergeToCanary: canaryTime(canarySeconds, ship, sha),
        prCiTime: ci.prCiTime,
        updateFailures: shipFailures(ship, sha),
      },
      phaseExit,
      recordedOn: date,
      schema: reportSchemaVersion,
    },
    "collected",
  );
};
