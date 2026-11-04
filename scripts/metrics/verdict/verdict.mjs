import { findMetric } from "../catalog/index.mjs";
import {
  isSampled,
  isUnavailable,
  measurementKey,
} from "../snapshot/index.mjs";
import { compareMeans, summarize } from "../statistics/index.mjs";

/**
 * Compares a head snapshot with a base snapshot under the catalog's policy.
 *
 * - `exact` metrics: any change is real. A worse change past `fail` fails,
 *   past `warn` warns, below both is `worse`; a commit trailer turns a
 *   failure or warning into `accepted`.
 * - `timing` metrics, `same-machine` mode (interleaved runs on one host):
 *   Welch's t-test; `warn` needs p < 0.01 and a change past `warn`. Timing
 *   never fails a run on its change.
 * - `timing` metrics, `stored` mode (a snapshot from another run or host):
 *   `trend`, never a verdict: wall time does not compare across machines.
 * - A metric with a `ceiling` fails, in either mode, when the head measures
 *   past it, whatever the base measured: the Node's idle base (D-177).
 */

/** @typedef {import("../catalog/index.mjs").MetricDefinition} MetricDefinition */
/** @typedef {import("../catalog/index.mjs").Threshold} Threshold */
/** @typedef {import("../snapshot/index.mjs").Measurement} Measurement */
/** @typedef {import("../snapshot/index.mjs").Snapshot} Snapshot */

/**
 * @typedef {"accepted" | "better" | "fail" | "insufficient" | "new" | "not comparable" | "removed" | "trend" | "unavailable" | "unchanged" | "warn" | "worse"} Verdict
 * @typedef {"same-machine" | "stored"} ComparisonMode
 */

/**
 * @typedef {Readonly<{
 *   base?: number;
 *   delta?: number;
 *   head?: number;
 *   interval?: Readonly<{ lower: number; upper: number }>;
 *   note?: string;
 *   pValue?: number;
 *   relative?: number;
 *   verdict: Verdict;
 * }>} Outcome
 * @typedef {Outcome & Readonly<{ key: string; metric: string; subject?: string }>} ComparisonRow
 */

/**
 * Below this p-value a timing change counts. Node.js advises two stars
 * because one in twenty comparisons passes 0.05 by chance.
 */
export const timingSignificance = 0.01;

/** Verdicts in report order, most urgent first. @type {ReadonlyArray<Verdict>} */
export const verdictOrder = Object.freeze([
  "fail",
  "warn",
  "accepted",
  "worse",
  "better",
  "unavailable",
  "insufficient",
  "not comparable",
  "new",
  "removed",
  "trend",
  "unchanged",
]);

/**
 * How much worse `head` is than `base`; positive means worse.
 * @param {MetricDefinition | undefined} definition @param {number} delta
 */
const worseness = (definition, delta) =>
  definition?.direction === "higher" ? -delta : delta;

/**
 * Whether a worse change of `amount` on a base of `base` passes a threshold.
 * @param {Threshold | undefined} threshold @param {number} amount @param {number} base
 */
export const exceeds = (threshold, amount, base) =>
  threshold !== undefined &&
  amount >= threshold.absolute &&
  (base === 0 || amount / Math.abs(base) >= threshold.relative);

/**
 * @param {Readonly<{ acceptance: string | undefined; level: "fail" | "warn" }>} input
 * @returns {Outcome}
 */
const flagged = ({ acceptance, level }) =>
  acceptance === undefined
    ? { verdict: level }
    : { note: `accepted: ${acceptance}`, verdict: "accepted" };

/**
 * @param {Readonly<{ acceptance: string | undefined; amount: number; base: number; definition: MetricDefinition }>} input
 * @returns {Outcome}
 */
const exactVerdict = ({ acceptance, amount, base, definition }) => {
  if (amount < 0) return { verdict: "better" };
  if (amount === 0) return { verdict: "unchanged" };
  if (exceeds(definition.fail, amount, base)) {
    return flagged({ acceptance, level: "fail" });
  }
  return exceeds(definition.warn, amount, base)
    ? flagged({ acceptance, level: "warn" })
    : { verdict: "worse" };
};

/**
 * Welch's test compares means, so a timing row reports the means, their
 * difference, and the difference and its 95% interval relative to the base.
 * @param {Readonly<{ acceptance: string | undefined; base: ReadonlyArray<number>; definition: MetricDefinition; head: ReadonlyArray<number> }>} input
 * @returns {Outcome}
 */
const timingVerdict = ({ acceptance, base, definition, head }) => {
  if (base.length < 2 || head.length < 2) {
    return {
      note: "needs two samples on each side (--runs)",
      verdict: "insufficient",
    };
  }
  const comparison = compareMeans(base, head);
  const baseMean = summarize(base).mean;
  const scale = baseMean === 0 ? 1 : baseMean;
  const amount = worseness(definition, comparison.difference);
  const significant = comparison.pValue < timingSignificance;
  const result = {
    base: baseMean,
    delta: comparison.difference,
    head: summarize(head).mean,
    interval: {
      lower: comparison.lower / scale,
      upper: comparison.upper / scale,
    },
    pValue: comparison.pValue,
    relative: comparison.difference / scale,
  };
  if (significant && exceeds(definition.warn, amount, baseMean)) {
    return { ...result, ...flagged({ acceptance, level: "warn" }) };
  }
  const better = significant && exceeds(definition.warn, -amount, baseMean);
  return { ...result, verdict: better ? "better" : "unchanged" };
};

/** @param {Measurement} measurement */
const valueOf = (measurement) =>
  isUnavailable(measurement) ? undefined : measurement.value;

/**
 * The verdict of two available measurements of one metric.
 * @param {Readonly<{ acceptance: string | undefined; base: Measurement; definition: MetricDefinition | undefined; head: Measurement; mode: ComparisonMode; platformsDiffer: boolean; values: Readonly<{ base: number; delta: number; head: number }> }>} input
 * @returns {Outcome}
 */
const catalogedOutcome = ({
  acceptance,
  base,
  definition,
  head,
  mode,
  platformsDiffer,
  values,
}) => {
  if (definition === undefined) {
    return { note: "not in the catalog", verdict: "trend" };
  }
  if (definition.perPlatform === true && platformsDiffer) {
    const note = "measured on different platforms";
    return { note, verdict: "not comparable" };
  }
  if (definition.noise === "exact") {
    const amount = worseness(definition, values.delta);
    return exactVerdict({ acceptance, amount, base: values.base, definition });
  }
  if (mode === "stored" || !isSampled(base) || !isSampled(head)) {
    return { note: "wall time from another run", verdict: "trend" };
  }
  const samples = { base: base.samples, head: head.samples };
  return timingVerdict({ acceptance, definition, ...samples });
};

/**
 * A measurement one side could not take. An exact metric the base measured
 * and the head no longer can fails: a broken collector or a missing artifact
 * must not pass, and then become the next baseline, unnoticed. A base that
 * could not measure a metric the head now does is a change of unit, and
 * a trailer alone accepts it.
 * @param {Readonly<{ acceptance: string | undefined; base: Measurement; head: Measurement }>} input
 * @returns {Outcome}
 */
const unavailableOutcome = ({ acceptance, base, head }) => {
  const note = [base, head]
    .flatMap((entry) => (isUnavailable(entry) ? [entry.reason] : []))
    .join("; ");
  const lost =
    !isUnavailable(base) && findMetric(head.metric)?.noise === "exact";
  const gained = isUnavailable(base) && !isUnavailable(head);
  if (!lost && !(gained && acceptance !== undefined)) {
    return { note, verdict: "unavailable" };
  }
  return acceptance === undefined
    ? { note: `no longer measured: ${note}`, verdict: "fail" }
    : { note: `accepted: ${acceptance}`, verdict: "accepted" };
};

/**
 * The outcome of a measurement both snapshots have.
 * @param {Readonly<{
 *   acceptances: ReadonlyMap<string, string>;
 *   base: Measurement;
 *   head: Measurement;
 *   key: string;
 *   mode: ComparisonMode;
 *   platformsDiffer: boolean;
 * }>} input
 * @returns {Outcome}
 */
const availableOutcome = ({
  acceptances,
  base,
  head,
  key,
  mode,
  platformsDiffer,
}) => {
  const [baseValue, headValue] = [valueOf(base), valueOf(head)];
  const acceptance = acceptances.get(key);
  if (baseValue === undefined || headValue === undefined) {
    return unavailableOutcome({ acceptance, base, head });
  }
  const delta = headValue - baseValue;
  const values = { base: baseValue, delta, head: headValue };
  const relative = baseValue === 0 ? {} : { relative: delta / baseValue };
  const definition = findMetric(head.metric);
  const context = { acceptance, base, definition, head, mode, platformsDiffer };
  return {
    ...values,
    ...relative,
    ...catalogedOutcome({ ...context, values }),
  };
};

/**
 * A head past its metric's ceiling fails, unless a trailer accepts it; the
 * row keeps the base beside it.
 * @param {Readonly<{ acceptance: string | undefined; base: Measurement | undefined; head: Measurement }>} input
 * @returns {Outcome | undefined} undefined when it has no ceiling or stays below
 */
const ceilingOutcome = ({ acceptance, base, head }) => {
  const ceiling = findMetric(head.metric)?.ceiling;
  const value = valueOf(head);
  if (ceiling === undefined || value === undefined) return;
  const limit = ceiling.accepted * (1 + ceiling.relative);
  if (value <= limit) return;
  const past = `past ${String(Math.round(limit))}, ${String(ceiling.relative * 100)}% above the accepted ${String(ceiling.accepted)}`;
  const baseValue = base === undefined ? undefined : valueOf(base);
  const delta = baseValue === undefined ? 0 : value - baseValue;
  const beside =
    baseValue === undefined
      ? {}
      : {
          base: baseValue,
          delta,
          ...(baseValue === 0 ? {} : { relative: delta / baseValue }),
        };
  /** @type {Pick<Outcome, "note" | "verdict">} */
  const outcome =
    acceptance === undefined
      ? { note: past, verdict: "fail" }
      : { note: `accepted: ${acceptance}; ${past}`, verdict: "accepted" };
  return { ...beside, head: value, ...outcome };
};

/**
 * The base of a measurement the head has and the base lacks. A new package
 * of an exact per-package metric the base measured (its dependencies or its
 * npm pack) starts from zero, so a new package's dependencies meet the same
 * policy as new dependencies of an existing one. Any other new measurement,
 * such as a new protocol export, is `new`.
 * @param {Measurement} head @param {boolean} baseHasMetric
 * @returns {Measurement | undefined}
 */
const zeroBase = (head, baseHasMetric) => {
  const definition = findMetric(head.metric);
  return baseHasMetric &&
    !isUnavailable(head) &&
    definition?.noise === "exact" &&
    definition.subject === "package"
    ? { ...head, value: 0 }
    : undefined;
};

/**
 * @param {Readonly<{
 *   acceptances: ReadonlyMap<string, string>;
 *   base: Measurement | undefined;
 *   baseHasMetric?: boolean;
 *   head: Measurement | undefined;
 *   mode: ComparisonMode;
 *   platformsDiffer: boolean;
 * }>} input
 * @returns {ComparisonRow}
 */
export const compareMeasurement = ({
  acceptances,
  base,
  baseHasMetric = false,
  head,
  mode,
  platformsDiffer,
}) => {
  const identity = /** @type {Measurement} */ (head ?? base);
  const key = measurementKey(identity);
  const subject =
    identity.subject === undefined ? {} : { subject: identity.subject };
  const row = { key, metric: identity.metric, ...subject };
  if (head === undefined) return { ...row, verdict: "removed" };
  const acceptance = acceptances.get(key);
  const ceiling = ceilingOutcome({ acceptance, base, head });
  if (ceiling !== undefined) return { ...row, ...ceiling };
  const compared = base ?? zeroBase(head, baseHasMetric);
  if (compared === undefined) return { ...row, verdict: "new" };
  const context = { acceptances, head, key, mode, platformsDiffer };
  return { ...row, ...availableOutcome({ ...context, base: compared }) };
};

/** @param {Snapshot} base @param {Snapshot} head */
const platformsDiffer = (base, head) =>
  base.environment.platform !== head.environment.platform ||
  base.environment.arch !== head.environment.arch;

/** @param {ComparisonRow} left @param {ComparisonRow} right */
const byUrgency = (left, right) =>
  verdictOrder.indexOf(left.verdict) - verdictOrder.indexOf(right.verdict) ||
  left.key.localeCompare(right.key);

/**
 * Every measurement of either snapshot, compared and sorted by urgency.
 * @param {Readonly<{ acceptances?: ReadonlyMap<string, string>; base: Snapshot; head: Snapshot; mode: ComparisonMode }>} input
 * @returns {ReadonlyArray<ComparisonRow>}
 */
export const compareSnapshots = ({
  acceptances = new Map(),
  base,
  head,
  mode,
}) => {
  const baseByKey = new Map(
    base.measurements.map((entry) => [measurementKey(entry), entry]),
  );
  const headByKey = new Map(
    head.measurements.map((entry) => [measurementKey(entry), entry]),
  );
  const differ = platformsDiffer(base, head);
  const baseMetrics = new Set(base.measurements.map(({ metric }) => metric));
  return [...new Set([...baseByKey.keys(), ...headByKey.keys()])]
    .map((key) => {
      const entry = headByKey.get(key);
      return compareMeasurement({
        acceptances,
        base: baseByKey.get(key),
        baseHasMetric: entry !== undefined && baseMetrics.has(entry.metric),
        head: entry,
        mode,
        platformsDiffer: differ,
      });
    })
    .toSorted(byUrgency);
};

/** @param {ReadonlyArray<ComparisonRow>} rows */
export const failingRows = (rows) =>
  rows.filter(({ verdict }) => verdict === "fail");
