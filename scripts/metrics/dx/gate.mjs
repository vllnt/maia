import { metricTable } from "./report.mjs";

/**
 * Compares a report with the baseline or the last accepted report, number by
 * number, by the tolerances of `metricTable`. Dropping a measured number
 * regresses; a number against `unmeasured` is new, never an improvement.
 * A phase exit records the local loop time, so a phase-exit report without it
 * fails whatever the baseline holds, and no accepted exception stands in for
 * the measurement.
 *
 * @typedef {import("./report.mjs").Report} Report
 * @typedef {Readonly<{ key: string; metric: string; tolerance: number; unit: string; value: number | undefined }>} Point
 */

const slack = 1e-9; // absorbs floating-point error at a tolerance's edge
const loopTime = "localLoop.median";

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
    unmeasured: point.value === undefined,
  };
};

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
  const earlier = pointsOf(baseline);
  const rows = pointsOf(report).map((point, index) =>
    rowOf(point, earlier[index]?.value, accepted.get(point.metric)),
  );
  return {
    failures: [
      ...rows
        .filter((row) => row.failing)
        .map((row) => `${row.name} regressed`),
      ...(report.phaseExit &&
      rows.some((row) => row.name === loopTime && row.unmeasured)
        ? [`${loopTime} is unmeasured in a phase-exit report`]
        : []),
      ...(report.phaseExit && !rows.some((row) => row.improved)
        ? ["a phase-exit report must improve at least one metric"]
        : []),
    ],
    table: rows.map((row) => row.line).join("\n"),
  };
};
