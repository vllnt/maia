import { phaseStepNames } from "../canary/canary-path.mjs";

import { metricTable, phaseStepMinutes } from "./report.mjs";

/**
 * Compares a report with the baseline or the last accepted report, number by
 * number, by the tolerances of `metricTable`. Dropping a measured number
 * regresses; a number against `unmeasured` is new, never an improvement.
 * A phase exit records the local loop time, so a phase-exit report without it
 * fails whatever the baseline holds, and no accepted exception stands in for
 * the measurement.
 *
 * A canary report and a phase report are not comparable as wholes: one says so
 * in its first line and compares the numbers both hold, the five timed steps
 * of metric 1 that both time and the two counts of metric 5, and nothing else.
 *
 * @typedef {import("./report.mjs").Report} Report
 * @typedef {Readonly<{ key: string; metric: string; tolerance: number; unit: string; value: number | undefined }>} Point
 */

const slack = 1e-9; // absorbs floating-point error at a tolerance's edge
const loopTime = "localLoop.median";
const sharedSteps = "mergeToCanary.fiveSharedSteps";
/** What fixes a loop-time failure, after its name (DX-3.1). */
const loopFixes = {
  regressed:
    "find the slow step in the timings pnpm check:changed prints and speed it up, or name the regression in acceptedExceptions with its tracking issue",
  unmeasured:
    "collect the report with --loop-times from git log -z --format=%B <last phase exit>..<sha>, the Loop-Time lines of the merged change sets",
};

/** @param {Report} report @returns {ReadonlyArray<Point>} */
const pointsOf = (report) =>
  Object.entries(metricTable).flatMap(([metric, rule]) =>
    Object.entries(rule.values).map(([key, tolerance]) => {
      const candidate = report.metrics[metric];
      const measured = candidate !== undefined && !("status" in candidate);
      const value = measured ? candidate.values[key] : undefined;
      return { key, metric, tolerance, unit: rule.unit, value };
    }),
  );

/**
 * The numbers a canary report and a phase report both hold: the minutes of the
 * five timed steps both time, which are a phase report's whole metric 1 and a
 * part of a canary report's, and the two counts of metric 5.
 * @param {Report} report @returns {ReadonlyArray<Point>}
 */
const sharedPointsOf = (report) =>
  pointsOf(report).flatMap((point) => {
    if (point.metric === "updateFailures") return [point];
    if (point.metric !== "mergeToCanary") return [];
    const value =
      report.canary === undefined ? point.value : phaseStepMinutes(report);
    return [{ ...point, key: "fiveSharedSteps", value }];
  });

/** @param {number | undefined} was @param {number | undefined} is @param {number} tolerance */
const verdictOf = (was, is, tolerance) => {
  if (was === undefined) return is === undefined ? "same" : "new";
  if (is === undefined) return "regressed";
  const allowed = was * tolerance + slack;
  if (!(is - was <= allowed)) return "regressed";
  return is - was < -allowed ? "improved" : "same";
};

/** @param {Point} point @param {number | undefined} was @param {string | undefined} reference */
const rowOf = (point, was, reference) => {
  const verdict = verdictOf(was, point.value, point.tolerance);
  const name = `${point.metric}.${point.key}`;
  const change = `${String(was ?? "unmeasured")} -> ${String(point.value ?? "unmeasured")} ${point.unit}`;
  const regressed = verdict === "regressed";
  const note = regressed && reference !== undefined ? ` (${reference})` : "";
  return {
    failing: regressed && reference === undefined,
    improved: verdict === "improved",
    line: `${name.padEnd(34)}${verdict.padEnd(10)}${change}${note}`,
    name,
  };
};

/**
 * How the gate compares two reports: number by number when both are phase
 * reports or both canary reports, and by the numbers both hold, with a line
 * that says so, when one is a canary report and the other is not. A canary
 * report that timed no step holds no part of metric 1, so the gate then
 * compares metric 5 alone.
 * @param {Report} report @param {Report} baseline
 */
const comparison = (report, baseline) => {
  const canary = report.canary === undefined ? baseline : report;
  if ((report.canary === undefined) === (baseline.canary === undefined)) {
    return { notes: [], points: pointsOf };
  }
  const timed = phaseStepMinutes(canary) !== undefined;
  const counts = "updateFailures.failedOrRolledBack and .sessionsDropped";
  /** @param {Report} one */
  const points = (one) =>
    sharedPointsOf(one).filter(
      ({ metric }) => timed || metric !== "mergeToCanary",
    );
  return {
    notes: [
      `A canary report and a phase report are not comparable as wholes; the keys compared: ${
        timed
          ? `${sharedSteps} (the minutes of the timed steps both hold: ${phaseStepNames.join("; ")}) and ${counts}`
          : `${counts}, because this canary report times no step`
      }.`,
    ],
    points,
  };
};

/** @param {string} name */
const regressed = (name) =>
  name === loopTime
    ? `${name} regressed: ${loopFixes.regressed}`
    : `${name} regressed`;

/**
 * Prints each number's verdict and lists what fails: a regression the report
 * does not accept in `acceptedExceptions` (the gate cannot tell who accepted;
 * the reference is what a reviewer checks), a phase-exit report without a
 * measured local loop time, and a phase-exit report that improves nothing.
 * @param {Report} report @param {Report} baseline
 * @returns {Readonly<{ failures: ReadonlyArray<string>; table: string }>}
 */
export const gateReport = (report, baseline) => {
  const accepted = new Map(
    report.acceptedExceptions.map((entry) => [entry.metric, entry.reference]),
  );
  const { notes, points } = comparison(report, baseline);
  const earlier = points(baseline);
  const rows = points(report).map((point, index) =>
    rowOf(point, earlier[index]?.value, accepted.get(point.metric)),
  );
  const unrecorded = pointsOf(report).some(
    (point) =>
      `${point.metric}.${point.key}` === loopTime && point.value === undefined,
  );
  return {
    failures: [
      ...rows.filter((row) => row.failing).map((row) => regressed(row.name)),
      ...(report.phaseExit && unrecorded
        ? [
            `${loopTime} is unmeasured in a phase-exit report: ${loopFixes.unmeasured}`,
          ]
        : []),
      ...(report.phaseExit && !rows.some((row) => row.improved)
        ? ["a phase-exit report must improve at least one metric"]
        : []),
    ],
    table: [...notes, ...rows.map((row) => row.line)].join("\n"),
  };
};
