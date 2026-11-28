import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { nearestRank, summarize } from "../statistics/index.mjs";

import { canaryStepNames, leftOut } from "./canary-path.mjs";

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
 * @typedef {Readonly<{ commit: string; installPath: string; kind: string; version: string }>} Canary the canary a canary report is of
 * @typedef {Readonly<{ acceptedExceptions: ReadonlyArray<Readonly<{ metric: string; reference: string }>>; canary?: Canary; label: string; metrics: Readonly<Record<string, Metric>>; phaseExit: boolean; recordedOn: string; schema: "maia.dx-report/v1" }>} Report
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

/** @param {unknown} value */
const isCommit = (value) =>
  typeof value === "string" && /^[0-9a-f]{40}$/u.test(value);

/** The units of a count: its numbers are whole. */
const countUnits = new Set(["count", "runs"]);

/** A recorded number: 0 or more, and whole when it counts. @param {unknown} value @param {string} unit */
const isMeasure = (value, unit) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  (!countUnits.has(unit) || Number.isInteger(value));

/** Whether a metric has no number: it says `unmeasured`, or holds no values. @param {unknown} metric */
const isUnmeasured = (metric) =>
  !isRecord(metric) || metric.status !== undefined || !isRecord(metric.values);

/** @param {string} name @param {unknown} candidate @param {MetricRule} rule */
const metricProblems = (name, candidate, rule) => {
  if (!isRecord(candidate)) return [`${name}: the metric is missing`];
  const { command, reason, sha, status, unit, values, window } = candidate;
  const numbers = Object.keys(rule.values);
  // One outcome, never both: `unmeasured` with values fails the check.
  const hasOutcome =
    status === undefined
      ? reason === undefined &&
        isRecord(values) &&
        numbers.every((key) => isMeasure(values[key], rule.unit))
      : status === "unmeasured" && isText(reason) && values === undefined;
  return [
    ...(isText(command) ? [] : [`${name}: command is missing`]),
    ...(isText(window) ? [] : [`${name}: window is missing`]),
    ...(isCommit(sha)
      ? []
      : [`${name}: sha must be a 40-character commit hash`]),
    ...(unit === rule.unit ? [] : [`${name}: unit must be ${rule.unit}`]),
    ...(hasOutcome
      ? []
      : [
          `${name}: needs ${numbers.join(" and ")} as ${countUnits.has(rule.unit) ? "whole numbers" : "numbers"} of 0 or more, or unmeasured and a reason, never both`,
        ]),
  ];
};

/** The ship metrics (1 and 5) a canary report must measure, at the canary's commit. */
const canaryMetrics = /** @type {const} */ ([
  "mergeToCanary",
  "updateFailures",
]);

/** The install path that puts the packed packages of a commit on a Node. */
const packedInstall = "packed-local-canary";
/** The stand-in that stops and starts the same code and installs nothing; its result never fills a canary report. */
const inProcessRestart = "in-process-restart";
/**
 * The kinds of canary a report may name, each with the one install path that
 * puts it on a Node. No collector input makes a published one today.
 * @type {Readonly<Record<string, string>>}
 */
const canaryInstalls = Object.freeze({
  local: packedInstall,
  published: "published-canary",
});

/** @param {unknown} value */
const isCanaryVersion = (value) =>
  typeof value === "string" && /^\d+\.\d+\.\d+-canary\.[1-9]\d*$/u.test(value);

/** @param {unknown} value */
const isSeconds = (value) => Number.isFinite(value) && Number(value) >= 0;

/** @param {unknown} value */
const isElapsed = (value) => isSeconds(value) && Number(value) > 0;

/** @param {unknown} value @returns {Record<string, unknown>} */
const recordOf = (value) => (isRecord(value) ? value : {});

/** @param {unknown} value @returns {ReadonlyArray<Record<string, unknown>>} */
const recordsOf = (value) => (Array.isArray(value) ? value.map(recordOf) : []);

/** Seconds to the millisecond. @param {number} seconds */
const toMillisecond = (seconds) => Math.round(seconds * 1000) / 1000;

/** The minutes of metric 1, to the hundredth. @param {number} seconds */
const minutesOf = (seconds) => Math.round(seconds / 0.6) / 100;

/** @typedef {ReadonlyArray<[boolean, string]>} Rules what must hold, and the problem when it does not */

/**
 * The steps of the local-canary path, in order and each with its seconds, and
 * their sum to the millisecond, as the recorded-canary command adds them: a
 * path takes no less than its parts.
 * @param {Record<string, unknown>} timing @returns {Rules}
 */
const timedStepRules = ({ seconds, steps }) => {
  const timed = recordsOf(steps);
  const sum = timed.reduce((total, step) => total + Number(step.seconds), 0);
  return [
    [
      timed.length === canaryStepNames.length &&
        timed.every(
          (step, index) =>
            step.name === canaryStepNames[index] && isElapsed(step.seconds),
        ),
      `steps must be, in order and each with seconds above 0: ${canaryStepNames.join("; ")}`,
    ],
    [
      isElapsed(seconds) && seconds === toMillisecond(sum),
      "seconds must be the sum of the steps",
    ],
  ];
};

const digits = String.raw`\d+(?:\.\d+)?`;
/** The parts metric 1's window names: the path's seconds with each step's, and the updater run's. */
const windowParts = Object.freeze({
  path: new RegExp(` in (${digits}) s \\(([^)]*)\\); 1-minute load`, "u"),
  step: new RegExp(`^(.+) (${digits})$`, "u"),
  update: new RegExp(`: (${digits}) s for the updater run`, "u"),
});

/**
 * What is wrong with the number of a canary report's metric 1 against the
 * parts its own window names: the minutes of the timed steps, which add up,
 * plus the updater run, never less and never another number.
 * @param {unknown} metric @returns {ReadonlyArray<string>}
 */
const canaryTimeProblems = (metric) => {
  const { values, window } = recordOf(metric);
  if (!isRecord(values)) return [];
  const [, seconds, list = ""] = windowParts.path.exec(String(window)) ?? [];
  const [, update] = windowParts.update.exec(String(window)) ?? [];
  const steps = list.split(", ").map((part) => {
    const [, name, taken] = windowParts.step.exec(part) ?? [];
    return { name, seconds: Number(taken) };
  });
  return timedStepRules({ seconds: Number(seconds), steps }).every(
    ([holds]) => holds,
  ) && values.median === minutesOf(Number(seconds) + Number(update))
    ? []
    : [
        "mergeToCanary: its number must be the minutes of the parts its window names, the timed steps, which add up, and the updater run",
      ];
};

/**
 * What is wrong with the counts of a canary report: a time for metric 1 says
 * every Node reached the canary, so no update failed or rolled back.
 * @param {Record<string, unknown>} metrics @returns {ReadonlyArray<string>}
 */
const canaryCountProblems = ({ mergeToCanary, updateFailures }) => {
  const failed = recordOf(recordOf(updateFailures).values).failedOrRolledBack;
  return isRecord(recordOf(mergeToCanary).values) && Number(failed) > 0
    ? [
        `updateFailures: failedOrRolledBack is ${String(failed)}, yet mergeToCanary has a time, which only a canary that reached every Node has`,
      ]
    : [];
};

/**
 * What is wrong with the canary a report names: its kind, version, commit and
 * install path, metrics 1 and 5 recorded at another commit than its own, a
 * time that is not its parts, and counts that contradict each other.
 * @param {unknown} canary @param {unknown} metrics @returns {ReadonlyArray<string>}
 */
const canaryProblems = (canary, metrics) => {
  if (canary === undefined) return [];
  const { commit, installPath, kind, version } = isRecord(canary) ? canary : {};
  const install = canaryInstalls[String(kind)];
  return [
    ...canaryTimeProblems(recordOf(metrics).mergeToCanary),
    ...canaryCountProblems(recordOf(metrics)),
    ...(install === undefined
      ? [`canary: kind must be ${Object.keys(canaryInstalls).join(" or ")}`]
      : []),
    ...(isCanaryVersion(version)
      ? []
      : ["canary: version must be a canary version (X.Y.Z-canary.N)"]),
    ...(isCommit(commit)
      ? []
      : ["canary: commit must be a 40-character commit hash"]),
    ...(install !== undefined && installPath === install
      ? []
      : [
          `canary: installPath must be ${Object.values(canaryInstalls).join(" or ")}, the one of its kind`,
        ]),
    ...canaryMetrics.flatMap((name) => {
      const metric = isRecord(metrics) ? metrics[name] : undefined;
      return isRecord(metric) && metric.sha === commit
        ? []
        : [`${name}: its commit is not the canary's`];
    }),
  ];
};

/** Metric 5's two counts, 0 where the report has none. @param {Report} report */
const failureCounts = (report) => {
  const metric = report.metrics.updateFailures;
  const { failedOrRolledBack = 0, sessionsDropped = 0 } =
    metric !== undefined && "values" in metric ? metric.values : {};
  return { failedOrRolledBack, sessionsDropped };
};

/** @param {number} count @param {string} what */
const counted = (count, what) =>
  count > 0 ? [`${String(count)} ${what}${count === 1 ? "" : "s"}`] : [];

/**
 * What a canary report counts against its canary: each dropped Session and
 * each failed or rolled-back update. A canary that kept every Session and
 * updated every Node counts nothing.
 * @param {Report} report @returns {ReadonlyArray<string>}
 */
export const canaryFailures = (report) => {
  const { failedOrRolledBack, sessionsDropped } = failureCounts(report);
  return [
    ...counted(sessionsDropped, "dropped Session"),
    ...counted(failedOrRolledBack, "failed or rolled-back update"),
  ];
};

/** A canary report's file: its run's start in UTC to the second, then the first 12 characters of the canary's commit, so the runs of one commit sort by time. */
const canaryFile = /^\d{8}T\d{6}Z-([0-9a-f]{12})\.json$/u;

/** The file name of the canary report of a run. @param {string} startedAt the run's start, an ISO date and time @param {string} sha */
export const canaryReportName = (startedAt, sha) =>
  `${startedAt.slice(0, 19).replaceAll(/[-:]/gu, "")}Z-${sha.slice(0, 12)}.json`;

/** The start of the canary's commit a file name carries; nothing for any other name. @param {string} path */
export const canaryCommitOf = (path) => canaryFile.exec(basename(path))?.[1];

/**
 * The report that counts for the canary of `path`: the newest run of the same
 * commit in its folder. A file not named as a canary report is its own.
 * @param {string} path
 */
export const newestCanaryReport = (path) => {
  const commit = canaryCommitOf(path);
  if (commit === undefined) return path;
  const runs = readdirSync(dirname(path)).filter(
    (name) => canaryCommitOf(name) === commit,
  );
  const newest = runs.toSorted().at(-1) ?? basename(path);
  return newest === basename(path) ? path : join(dirname(path), newest);
};

/**
 * Why a valid report is no record of a canary: it names no canary, or leaves
 * metric 1 or 5 unmeasured. A canary whose update failed or rolled back has
 * no time to installed, so its metric 1 alone may say so.
 * @param {Report} report @returns {ReadonlyArray<string>}
 */
export const canaryReportProblems = (report) => {
  const failed = failureCounts(report).failedOrRolledBack > 0;
  const unmeasured = canaryMetrics.filter(
    (name) =>
      isUnmeasured(report.metrics[name]) &&
      !(failed && name === "mergeToCanary"),
  );
  return [
    ...(report.canary === undefined
      ? ["names no canary (kind, version, commit and install path)"]
      : []),
    ...(unmeasured.length === 0
      ? []
      : [`leaves ${unmeasured.join(" and ")} unmeasured`]),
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
  const { canary } = report;
  return [
    ...canaryProblems(canary, metrics),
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

const shipSchemaVersion = "maia.ship-result/v2";
/** The file the recorded-canary command writes: each timed step of one canary's build, pack and verify. */
export const timingSchemaVersion = "maia.canary-timing/v1";
const canaryCommand =
  "pnpm metrics:canary (scripts/metrics/dx/canary.mjs), which times each step of the local-canary path (scripts/metrics/dx/canary-path.mjs), runs the packed-install case of the upgrade suite and passes its own timing file and ship result to collect";
const shipCommand =
  "MAIA_NODE_RUN_LINUX_HOST=1 MAIA_NODE_SHIP_RESULT=<file> vitest run src/testing/restart-session.integration.test.ts in services/node, in a delegated cgroup; node scripts/metrics/dx/dx.mjs collect --ship-result <file>";
const standIn =
  "The ship result is of the in-process restart, a stand-in that stops and starts the same code and installs nothing: it is no canary install.";

/** @param {unknown} value */
const isCount = (value) => Number.isInteger(value) && Number(value) >= 0;

/** The date and time in a recorded file. @param {unknown} value */
const isInstant = (value) =>
  isText(value) && Number.isFinite(Date.parse(value));

/**
 * @typedef {{ path: string; canary?: string; limit?: string; previous?: string }} ShipInstall
 * @typedef {{ install: ShipInstall; nodes: number; recordedAt: string; seconds: { build: number; update: number }; sessions: { after: number; before: number; dropped: number }; updates: { failedOrRolledBack: number; updated: number } }} ShipResult
 * @typedef {{ load: { after: number; before: number }; seconds: number; startedAt: string; steps: ReadonlyArray<{ name: string; seconds: number }>; version: string }} Timing
 */

/**
 * The input `candidate` once nothing is wrong with it; no input is no value.
 * @template T
 * @param {string} what @param {unknown} candidate @param {Rules} rules @returns {T | undefined}
 */
const accepted = (what, candidate, rules) => {
  if (candidate === undefined) return;
  const problems = rules.filter(([holds]) => !holds).map(([, text]) => text);
  if (problems.length > 0) {
    throw new Error(`Invalid ${what}:\n- ${problems.join("\n- ")}`);
  }
  return /** @type {T} */ (candidate);
};

/** @param {Record<string, unknown>} ship @returns {Rules} */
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
      before === nodes,
      "each Node needs one live Session before the update, so sessions.before is the number of Nodes",
    ],
    [
      isCount(failedOrRolledBack) && isCount(updated),
      "updates needs failedOrRolledBack and updated",
    ],
    [
      !(Number(updated) + Number(failedOrRolledBack) > Number(nodes)),
      "updated and failedOrRolledBack count more Nodes than there are: one updater run leaves a Node updated, or failed or rolled back, never both",
    ],
  ];
};

/**
 * What each Node itself answered around a packed install: the previous
 * version before, and the canary's from a new process on every Node counted
 * as updated.
 * @param {Record<string, unknown>} install @param {unknown} nodes @param {unknown} updated @returns {Rules}
 */
const shipAnswerRules = ({ canary, previous, reported }, nodes, updated) => {
  const answers = recordsOf(reported).map(({ after, before, node }) => ({
    after: recordOf(after),
    before: recordOf(before),
    node,
  }));
  const fromPrevious = answers.filter(
    ({ before, node }) =>
      isText(node) && isText(before.instanceId) && before.version === previous,
  );
  const reached = answers.filter(
    ({ after, before }) =>
      after.version === canary && after.instanceId !== before.instanceId,
  );
  return [
    [
      answers.length === nodes && fromPrevious.length === answers.length,
      "install.reported needs what each Node answered before the update, at the previous version",
    ],
    [
      reached.length === updated,
      "updates.updated is not the number of Nodes that answered at the canary's version from a new process",
    ],
  ];
};

/**
 * The install path of a ship result, a closed set. A packed install also
 * names the canary and the previous version, and holds each Node's answers.
 * @param {Record<string, unknown>} ship @returns {Rules}
 */
const shipInstallRules = ({ install, nodes, updates }) => {
  const packed = recordOf(install);
  const { canary, limit, path, previous } = packed;
  if (path === inProcessRestart) return [];
  return [
    [
      path === packedInstall,
      `install.path must be ${packedInstall} or ${inProcessRestart}`,
    ],
    [
      [canary, previous].every(isCanaryVersion) && canary !== previous,
      "install needs canary and previous, two canary versions",
    ],
    [isText(limit), "install.limit is missing"],
    ...shipAnswerRules(packed, nodes, recordOf(updates).updated),
  ];
};

/**
 * The ship result of the commit `sha`, read from the result file of the
 * upgrade suite's ship case (`services/node/src/testing/ship-result.ts`): that
 * commit's clean build on at least 2 Nodes, each with a live Session before
 * the update, with counts that add up and an updater run that took time.
 * @param {unknown} result @param {string} sha @returns {ShipResult | undefined}
 */
const shipOf = (result, sha) => {
  const ship = recordOf(result);
  const { build, update } = recordOf(ship.seconds);
  return accepted("ship result", result, [
    [ship.schema === shipSchemaVersion, `needs schema ${shipSchemaVersion}`],
    [ship.commit === sha, `its commit is not --sha ${sha}`],
    [ship.clean === true, "its build had uncommitted changes"],
    [isInstant(ship.recordedAt), "recordedAt must be a date and time"],
    [
      isSeconds(build) && isElapsed(update),
      "seconds needs build, and update above 0",
    ],
    ...shipCountRules(ship),
    ...shipInstallRules(ship),
  ]);
};

/**
 * The timing file of the canary of the commit `sha`, as the recorded-canary
 * command writes it: every step of the local-canary path, in order, each with
 * its seconds, their sum, when the first step started and the load around it.
 * @param {unknown} file @param {string} sha @returns {Timing | undefined}
 */
const timingOf = (file, sha) => {
  const timing = recordOf(file);
  const { after, before } = recordOf(timing.load);
  return accepted("canary timing", file, [
    [
      timing.schema === timingSchemaVersion,
      `needs schema ${timingSchemaVersion}`,
    ],
    [timing.kind === "local", "kind must be local"],
    [timing.commit === sha, `its commit is not --sha ${sha}`],
    [
      isCanaryVersion(timing.version),
      "version must be a canary version (X.Y.Z-canary.N)",
    ],
    [isInstant(timing.startedAt), "startedAt must be a date and time"],
    ...timedStepRules(timing),
    [isSeconds(before) && isSeconds(after), "load needs before and after"],
  ]);
};

/**
 * Refuses a ship result that is not of the timed canary: another version, or
 * recorded before that canary's build started, so an earlier run's file.
 * @param {Timing | undefined} timing @param {ShipResult | undefined} ship
 */
const assertSameCanary = (timing, ship) => {
  if (timing === undefined || ship?.install.path !== packedInstall) return;
  accepted("ship result", ship, [
    [
      ship.install.canary === timing.version,
      `it is of canary ${String(ship.install.canary)}, the timing of ${timing.version}`,
    ],
    [
      Date.parse(ship.recordedAt) >= Date.parse(timing.startedAt),
      "it was recorded before this canary's build started, so it is an earlier run's",
    ],
  ]);
};

/** @param {ShipResult} ship */
const shipRun = ({ install, nodes, recordedAt }) =>
  `1 run recorded ${recordedAt} on ${String(nodes)} local test Nodes, ${
    install.path === packedInstall
      ? `updated from ${String(install.previous)} to ${String(install.canary)} by the updater's install step (${packedInstall}); ${String(install.limit)}`
      : `stopped and started in the test process (${inProcessRestart}), nothing installed`
  }`;

/** @param {ShipResult} ship */
const shipReached = ({ nodes, updates }) =>
  `${String(updates.updated)} of ${String(nodes)} Nodes`;

/**
 * Why a canary has no time from build start to installed on Nodes: an input
 * is missing, the update installed nothing, or a Node did not reach it.
 * @param {Timing | undefined} timing @param {ShipResult | undefined} ship
 */
const canaryGap = (timing, ship) => {
  if (timing === undefined) {
    return "No --canary-timing: nothing timed the build and pack of this canary. pnpm metrics:canary makes the file.";
  }
  if (ship === undefined) {
    return "No --ship-result: no updater run took this canary to the Nodes.";
  }
  if (ship.install.path !== packedInstall) return standIn;
  return ship.updates.updated < ship.nodes
    ? `${shipReached(ship)} reached the canary, so it has no time to installed.`
    : undefined;
};

/** What metric 1 is, said first in its window so nobody reads it as merge-to-registry time. */
const canaryMeaning =
  "Build start to packed canary installed on the test Nodes, each with a live Session, on one host; no merge, CI or registry time is in it";

/** @param {Timing} timing */
const timingWindow = ({ load, seconds, startedAt, steps, version }) =>
  `canary ${version} built from ${startedAt} in ${String(seconds)} s (${steps
    .map((step) => `${step.name} ${String(step.seconds)}`)
    .join(
      ", ",
    )}); 1-minute load ${String(load.before)} before and ${String(load.after)} after; steps of the release workflow's build left out: ${Object.keys(leftOut).join(", ")}`;

/**
 * The command and window of metric 1: what the number is, the timed steps of
 * the canary's build, then the ship run with its updater time. The suite's own
 * build of the process host goes in the window, never in the number.
 * @param {Timing | undefined} timing @param {ShipResult | undefined} ship
 */
const canaryProvenance = (timing, ship) => {
  const shipped =
    ship === undefined
      ? []
      : [
          `${shipRun(ship)}: ${String(ship.seconds.update)} s for the updater run, drains included; the ${String(ship.seconds.build)} s the suite took to build the process host are not in the number`,
        ];
  return {
    command: [
      ...(timing === undefined ? [] : [canaryCommand]),
      ...(ship === undefined ? [] : [shipCommand]),
    ].join("; then "),
    window: [
      canaryMeaning,
      ...(timing === undefined ? [] : [timingWindow(timing)]),
      ...shipped,
    ].join("; "),
  };
};

/**
 * Metric 1: the seconds of the canary's timing file, from build start to
 * staged for the update, plus the updater run of a packed-install ship result
 * whose every Node reached the canary, in minutes. The key stays `median`
 * (D-368); one canary gives one run. Without either input, with the stand-in
 * or with a Node left behind, the metric stays unmeasured and says why.
 * @param {Timing | undefined} timing @param {ShipResult | undefined} ship @param {string} sha
 */
const canaryTime = (timing, ship, sha) => {
  if (timing === undefined && ship === undefined) {
    return pending("mergeToCanary", sha);
  }
  const reason = canaryGap(timing, ship);
  const outcome =
    reason !== undefined || timing === undefined || ship === undefined
      ? { reason: String(reason), status: /** @type {const} */ ("unmeasured") }
      : { values: { median: minutesOf(timing.seconds + ship.seconds.update) } };
  return metric("mergeToCanary", {
    ...canaryProvenance(timing, ship),
    sha,
    ...outcome,
  });
};

/**
 * Metric 5 of a ship result: the updates that failed or rolled back, and the
 * Sessions dropped. Pending without a ship result, and unmeasured from the
 * in-process stand-in, whose counts are of no install.
 * @param {ShipResult | undefined} ship @param {string} sha
 */
const shipFailures = (ship, sha) => {
  if (ship === undefined) return pending("updateFailures", sha);
  const { install, sessions, updates } = ship;
  const outcome =
    install.path === packedInstall
      ? {
          values: {
            failedOrRolledBack: updates.failedOrRolledBack,
            sessionsDropped: sessions.dropped,
          },
        }
      : { reason: standIn, status: /** @type {const} */ ("unmeasured") };
  return metric("updateFailures", {
    command: shipCommand,
    sha,
    window: `${shipRun(ship)}: ${shipReached(ship)} updated, ${String(updates.failedOrRolledBack)} failed or rolled back; ${String(sessions.before)} live Sessions before the update, ${String(sessions.after)} kept, ${String(sessions.dropped)} dropped`,
    ...outcome,
  });
};

/**
 * The canary a report is of: the one a packed-install ship result put on the
 * Nodes. Any other report names none.
 * @param {ShipResult | undefined} ship @param {string} sha
 */
const canaryOf = (ship, sha) =>
  ship?.install.path === packedInstall
    ? {
        canary: {
          commit: sha,
          installPath: packedInstall,
          kind: "local",
          version: ship.install.canary,
        },
      }
    : {};

/**
 * Builds a report from `gh run list` JSON (metrics 2 and 4), recorded gate
 * durations (metric 3), the upgrade suite's ship result (metric 5) and, with
 * it, the timing file of the same canary (metric 1). A packed-install ship
 * result makes it a canary report, which names its canary. A metric without
 * its input stays unmeasured until recorded.
 * @param {Readonly<{ canaryTiming?: unknown; changeSet?: string | undefined; date: string; gateSeconds: ReadonlyArray<number>; label: string; phaseExit: boolean; runs: unknown; sha: string; shipResult?: unknown; window: string }>} options
 * @returns {Report}
 */
export const collectReport = (options) => {
  const { changeSet, date, gateSeconds, label, phaseExit, runs, sha, window } =
    options;
  const { canaryTiming, shipResult } = options;
  if (!Array.isArray(runs)) {
    throw new TypeError("The runs must be the JSON array of gh run list.");
  }
  const ci = ciMetrics(runs, window, sha);
  const ship = shipOf(shipResult, sha);
  const timing = timingOf(canaryTiming, sha);
  assertSameCanary(timing, ship);
  return validated(
    {
      acceptedExceptions: [],
      ...canaryOf(ship, sha),
      label,
      metrics: {
        flakyCiReruns: ci.flakyCiReruns,
        localLoop: localLoop(gateSeconds, changeSet, sha),
        mergeToCanary: canaryTime(timing, ship, sha),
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
