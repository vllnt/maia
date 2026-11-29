import { parse } from "yaml";

import { nearestRank, summarize } from "../statistics/index.mjs";

import { isRecord } from "./report.mjs";

/**
 * The Phase 1 exit target for pull request CI time (roadmap DX-IMPROVE-1),
 * judged over recent `ci.yml` pull request runs with their jobs. A run's time
 * is its job work (D-446): the critical path through the workflow's `needs:`
 * graph, where each job counts its start to its completion and never the time
 * it waited for a runner. A matrix job counts its slowest instance, and a job
 * that did not succeed counts 0. The median and the nearest-rank p90 come from
 * those paths. A required job is a job that ran to success: skipped jobs
 * and the cancel-after watchers are not. The wall time, creation to last
 * update, stays in the report as information.
 *
 * @typedef {Readonly<{ end: number; name: string; start: number }>} Timed
 * @typedef {Readonly<{ jobs: ReadonlyArray<Readonly<{ minutes: number; name: string }>>; path: number; wall: number; waiting: number }>} Measured
 * @typedef {Readonly<{ label: string; limit: number; missed: boolean; note: string; value: number }>} Row
 * @typedef {Readonly<{ needs: ReadonlyMap<string, ReadonlyArray<string>>; names: ReadonlyMap<string, ReadonlySet<string>>; source: string }>} Graph
 */

const limits = { job: 10, median: 8, p90: 15 };
const minimumRuns = 10;
const watcher = /^Cancel the run if .+ fails$/u;
const matrixValue = /\$\{\{\s*matrix\.([\w-]+)\s*\}\}/gu;
const millisecondsPerMinute = 60_000;

/** @param {unknown} value */
const time = (value) =>
  typeof value === "string" ? Date.parse(value) : Number.NaN;

/** @param {number} value */
const tenths = (value) => Math.round(value * 10) / 10;

/** @param {unknown} value @returns {ReadonlyArray<string>} */
const strings = (value) => {
  if (Array.isArray(value)) return value.map(String);
  return value === undefined ? [] : [String(value)];
};

/**
 * The display names one job gets: its `name` (its id when it has none), once
 * per `strategy.matrix.include` entry when the name reads a matrix value.
 * @param {string} id @param {Record<string, unknown>} job
 */
const displayNames = (id, job) => {
  const name = typeof job.name === "string" ? job.name : id;
  const strategy = isRecord(job.strategy) ? job.strategy : {};
  const matrix = isRecord(strategy.matrix) ? strategy.matrix : {};
  const include = Array.isArray(matrix.include) ? matrix.include : [];
  if (name.search(matrixValue) === -1 || include.length === 0) return [name];
  return include.map((entry) =>
    name.replaceAll(matrixValue, (_, key) =>
      isRecord(entry) ? String(entry[String(key)]) : "",
    ),
  );
};

/**
 * Each display name with the jobs that show it.
 * @param {ReadonlyArray<Readonly<{ id: string; names: ReadonlyArray<string> }>>} entries
 * @returns {ReadonlyMap<string, ReadonlySet<string>>}
 */
const nameIndex = (entries) =>
  entries
    .flatMap(({ id, names }) => names.map((name) => ({ id, name })))
    .reduce(
      (known, { id, name }) =>
        known.set(name, new Set([...(known.get(name) ?? []), id])),
      /** @type {Map<string, ReadonlySet<string>>} */ (new Map()),
    );

/**
 * Reads the `needs:` graph of a GitHub Actions workflow and the display names
 * of its jobs.
 * @param {string} text the workflow YAML @param {string} source where it came from, for the report
 * @returns {Graph}
 */
export const needsGraph = (text, source) => {
  const workflow = /** @type {unknown} */ (parse(text));
  const jobs =
    isRecord(workflow) && isRecord(workflow.jobs) ? workflow.jobs : undefined;
  if (jobs === undefined || Object.keys(jobs).length === 0) {
    throw new TypeError(`Cannot judge: ${source} has no jobs.`);
  }
  const entries = Object.entries(jobs).map(([id, job]) => {
    const fields = isRecord(job) ? job : {};
    return {
      id,
      names: displayNames(id, fields),
      needs: strings(fields.needs),
    };
  });
  const needs = new Map(entries.map((job) => [job.id, job.needs]));
  const [unknown] = entries.flatMap(({ id, needs: needed }) =>
    needed.filter((need) => !needs.has(need)).map((need) => ({ id, need })),
  );
  if (unknown !== undefined) {
    throw new TypeError(
      `Cannot judge: job ${unknown.id} in ${source} needs ${unknown.need}, which is not a job.`,
    );
  }
  return { names: nameIndex(entries), needs, source };
};

/** @param {unknown} job @returns {job is Record<string, unknown>} */
const succeeded = (job) =>
  isRecord(job) &&
  job.conclusion === "success" &&
  !watcher.test(String(job.name));

/** @param {unknown} jobs @returns {ReadonlyArray<Timed>} */
const requiredJobs = (jobs) =>
  (Array.isArray(jobs) ? jobs : []).filter(succeeded).map((job) => ({
    end: time(job.completedAt),
    name: String(job.name),
    start: time(job.startedAt),
  }));

/**
 * The milliseconds in which at least one job ran: jobs that overlap count once.
 * @param {ReadonlyArray<Timed>} timed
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
 * The longest chain of job work through the graph: each job weighs its
 * slowest timed instance, a job with none weighs 0.
 * @param {Graph} graph @param {ReadonlyMap<string, number>} weights
 */
const criticalPath = (graph, weights) => {
  /** @type {Map<string, number>} */
  const longest = new Map();
  /** @param {string} id @param {ReadonlyArray<string>} trail @returns {number} */
  const through = (id, trail) => {
    const known = longest.get(id);
    if (known !== undefined) return known;
    if (trail.includes(id)) {
      throw new TypeError(
        `Cannot judge: the needs of ${graph.source} form a cycle through ${id}.`,
      );
    }
    const before = (graph.needs.get(id) ?? []).map((need) =>
      through(need, [...trail, id]),
    );
    const total = (weights.get(id) ?? 0) + Math.max(0, ...before);
    longest.set(id, total);
    return total;
  };
  return Math.max(...[...graph.needs.keys()].map((id) => through(id, [])));
};

/**
 * Each job's weight: the milliseconds of its slowest timed instance. A timed
 * job the graph names never or twice fails closed.
 * @param {Graph} graph @param {string} label @param {ReadonlyArray<Timed>} timed
 * @returns {ReadonlyMap<string, number>}
 */
const weightsOf = (graph, label, timed) =>
  timed.reduce((weights, { end, name, start }) => {
    const ids = [...(graph.names.get(name) ?? [])];
    if (ids.length !== 1) {
      throw new TypeError(
        `Cannot judge: ${label} has job "${name}", which the needs graph of ${graph.source} ${ids.length === 0 ? "does not name" : `names as ${ids.join(" and ")}`}.`,
      );
    }
    const [id = ""] = ids;
    return weights.set(id, Math.max(weights.get(id) ?? 0, end - start));
  }, /** @type {Map<string, number>} */ (new Map()));

/**
 * The run's job work on its critical path, the minutes of each required job,
 * and as information its wall time and the minutes in which no required job
 * was running.
 * @param {Graph} graph
 * @returns {(run: unknown, index: number) => Measured}
 */
const measure = (graph) => (run, index) => {
  const { createdAt, jobs, updatedAt } = isRecord(run) ? run : {};
  const label = `run ${String(index + 1)}`;
  const wall = time(updatedAt) - time(createdAt);
  const timed = requiredJobs(jobs);
  if (
    !(wall > 0) ||
    timed.length === 0 ||
    timed.some(({ end, start }) => !(end >= start))
  ) {
    throw new TypeError(
      `Cannot judge: ${label} needs createdAt, updatedAt and a start and end time for each job that succeeded.`,
    );
  }
  return {
    jobs: timed.map(({ end, name, start }) => ({
      minutes: (end - start) / millisecondsPerMinute,
      name,
    })),
    path:
      criticalPath(graph, weightsOf(graph, label, timed)) /
      millisecondsPerMinute,
    waiting: (wall - running(timed)) / millisecondsPerMinute,
    wall: wall / millisecondsPerMinute,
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

/** @param {ReadonlyArray<Measured>} measured @param {"path" | "wall"} key */
const spread = (measured, key) => {
  const minutes = measured
    .map((run) => run[key])
    .toSorted((left, right) => left - right);
  return {
    median: summarize(minutes).median,
    p90: nearestRank(minutes, 0.9),
  };
};

/** @param {ReadonlyArray<Measured>} measured */
const judge = (measured) => {
  const { median, p90 } = spread(measured, "path");
  const slowest = measured
    .flatMap((run) => run.jobs)
    .reduce((longest, job) => (job.minutes > longest.minutes ? job : longest));
  return {
    rows: [
      row("median", limits.median, median),
      row("p90", limits.p90, p90),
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
const wallTime = (measured) => {
  const { median, p90 } = spread(measured, "wall");
  const sum = (/** @type {"wall" | "waiting"} */ key) =>
    measured.reduce((total, run) => total + run[key], 0);
  const share = Math.round((100 * sum("waiting")) / sum("wall"));
  return `Information, not a verdict: wall time (created to last update) median ${String(tenths(median))} min, p90 ${String(tenths(p90))} min; ${String(share)}% of the wall time no job was running: the run waited for a runner.`;
};

/** @param {unknown} runs @param {Graph} graph @returns {ReadonlyArray<Measured>} */
const measureAll = (runs, graph) => {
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
  return runs.map(measure(graph));
};

/**
 * Prints the median and the p90 of the job work and the slowest required job
 * against their limits, then the wall time and the share of it in which no
 * job ran (information, no verdict), and lists each missed target and the
 * slowest required job.
 * @param {unknown} runs @param {Graph} graph
 * @returns {Readonly<{ failures: ReadonlyArray<string>; table: string }>}
 */
export const targetReport = (runs, graph) => {
  const measured = measureAll(runs, graph);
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
      `Pull request CI job work over ${String(measured.length)} runs (D-446): the critical path through the needs graph of ${graph.source}, each job from start to completion, no queue time`,
      ...rows.map(line),
      wallTime(measured),
    ].join("\n"),
  };
};
