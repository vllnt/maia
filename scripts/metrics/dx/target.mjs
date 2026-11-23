import { nearestRank, summarize } from "../statistics/index.mjs";

import { isRecord } from "./report.mjs";

/**
 * The Phase 1 exit target for pull request CI time (roadmap DX-IMPROVE-1),
 * judged over recent `ci.yml` pull request runs with their jobs. A run's time
 * is creation to last update, and the median and the nearest-rank p90 are the
 * ones `report.mjs` records for metric 2. A required job is a job that ran to
 * success: skipped jobs and the cancel-after watchers are not.
 *
 * @typedef {Readonly<{ minutes: number; name: string }>} Job
 * @typedef {Readonly<{ jobs: ReadonlyArray<Job>; minutes: number; waiting: number }>} Measured
 * @typedef {Readonly<{ label: string; limit: number; missed: boolean; note: string; value: number }>} Row
 */

const limits = { job: 10, median: 8, p90: 15 };
const minimumRuns = 10;
const watcher = /^Cancel the run if .+ fails$/u;
const millisecondsPerMinute = 60_000;

/** @param {unknown} value */
const time = (value) =>
  typeof value === "string" ? Date.parse(value) : Number.NaN;

/** @param {number} value */
const tenths = (value) => Math.round(value * 10) / 10;

/** @param {unknown} job @returns {job is Record<string, unknown>} */
const succeeded = (job) =>
  isRecord(job) &&
  job.conclusion === "success" &&
  !watcher.test(String(job.name));

/** @param {unknown} jobs */
const requiredJobs = (jobs) =>
  (Array.isArray(jobs) ? jobs : []).filter(succeeded).map((job) => ({
    end: time(job.completedAt),
    name: String(job.name),
    start: time(job.startedAt),
  }));

/**
 * The milliseconds in which at least one job ran: jobs that overlap count once.
 * @param {ReadonlyArray<Readonly<{ end: number; start: number }>>} timed
 */
const running = (timed) =>
  timed
    .toSorted((left, right) => left.start - right.start)
    .reduce(
      ({ total, until }, { end, start }) => ({
        total: total + Math.max(0, end - Math.max(start, until)),
        until: Math.max(until, end),
      }),
      { total: 0, until: Number.NEGATIVE_INFINITY },
    ).total;

/**
 * The run's minutes, the minutes of each required job, and the minutes in
 * which no required job was running: before the first, between jobs (a job
 * waiting for a runner) and after the last.
 * @param {unknown} run @param {number} index @returns {Measured}
 */
const measure = (run, index) => {
  const { createdAt, jobs, updatedAt } = isRecord(run) ? run : {};
  const wall = time(updatedAt) - time(createdAt);
  const timed = requiredJobs(jobs);
  if (
    !(wall > 0) ||
    timed.length === 0 ||
    timed.some(({ end, start }) => !(end >= start))
  ) {
    throw new TypeError(
      `Cannot judge: run ${String(index + 1)} needs createdAt, updatedAt and a start and end time for each job that succeeded.`,
    );
  }
  return {
    jobs: timed.map(({ end, name, start }) => ({
      minutes: (end - start) / millisecondsPerMinute,
      name,
    })),
    minutes: wall / millisecondsPerMinute,
    waiting: (wall - running(timed)) / millisecondsPerMinute,
  };
};

/** @param {string} label @param {number} limit @param {number} value @returns {Row} */
const row = (label, limit, value) => ({
  label,
  limit,
  missed: tenths(value) > limit,
  note: "",
  value: tenths(value),
});

/** @param {ReadonlyArray<Measured>} measured */
const judge = (measured) => {
  const minutes = measured
    .map((run) => run.minutes)
    .toSorted((left, right) => left - right);
  const slowest = measured
    .flatMap((run) => run.jobs)
    .reduce((longest, job) => (job.minutes > longest.minutes ? job : longest));
  return {
    rows: [
      row("median", limits.median, summarize(minutes).median),
      row("p90", limits.p90, nearestRank(minutes, 0.9)),
      {
        ...row("slowest required job", limits.job, slowest.minutes),
        note: slowest.name,
      },
    ],
    slowest: `${slowest.name}, ${String(tenths(slowest.minutes))} min`,
  };
};

/** @param {Row} row */
const line = ({ label, limit, missed, note, value }) =>
  [
    label.padEnd(22),
    `${String(value)} min`.padEnd(10),
    `${String(limit)} min`.padEnd(8),
    (missed ? "missed" : "met").padEnd(8),
    note,
  ]
    .join("")
    .trimEnd();

/** @param {ReadonlyArray<Measured>} measured */
const waitingShare = (measured) => {
  const sum = (/** @type {"minutes" | "waiting"} */ key) =>
    measured.reduce((total, run) => total + run[key], 0);
  return Math.round((100 * sum("waiting")) / sum("minutes"));
};

/** @param {unknown} runs @returns {ReadonlyArray<Measured>} */
const measureAll = (runs) => {
  if (!Array.isArray(runs)) {
    throw new TypeError(
      "The runs must be a JSON array, one entry per run with its jobs.",
    );
  }
  if (runs.length < minimumRuns) {
    throw new RangeError(
      `Cannot judge: ${String(runs.length)} runs, at least ${String(minimumRuns)} are needed.`,
    );
  }
  return runs.map(measure);
};

/**
 * Prints the median, the p90 and the slowest required job against their
 * limits, then the share of the wall time in which no job ran (information,
 * no verdict), and lists each missed target and the slowest required job.
 * @param {unknown} runs
 * @returns {Readonly<{ failures: ReadonlyArray<string>; table: string }>}
 */
export const targetReport = (runs) => {
  const measured = measureAll(runs);
  const { rows, slowest } = judge(measured);
  const missed = rows
    .filter((entry) => entry.missed)
    .map(
      ({ label, limit, value }) =>
        `${label} ${String(value)} min is over ${String(limit)} min`,
    );
  return {
    failures:
      missed.length === 0
        ? []
        : [...missed, `slowest required job: ${slowest}`],
    table: [
      `Pull request CI time over ${String(measured.length)} runs`,
      ...rows.map(line),
      `Information, not a verdict: ${String(waitingShare(measured))}% of the wall time no job was running: the run waited for a runner.`,
    ].join("\n"),
  };
};
