/**
 * Dependency-free statistics for repeated measurements: a summary, Welch's
 * t-test and a confidence interval for the difference of two means. Node.js
 * compares benchmark runs with the same test (benchmark/compare.R); it
 * assumes neither equal variances nor equal sample counts.
 */

/**
 * @typedef {Readonly<{
 *   count: number;
 *   max: number;
 *   mean: number;
 *   median: number;
 *   min: number;
 *   p95: number;
 *   standardDeviation: number;
 * }>} Summary
 */

/**
 * @typedef {Readonly<{
 *   degreesOfFreedom: number;
 *   difference: number;
 *   lower: number;
 *   pValue: number;
 *   upper: number;
 * }>} MeanComparison
 */

/** The nearest-rank percentile of sorted values, `fraction` from 0 to 1. @param {ReadonlyArray<number>} sorted @param {number} fraction */
export const nearestRank = (sorted, fraction) =>
  sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? Number.NaN;

/** @param {ReadonlyArray<number>} samples @returns {Summary} */
export const summarize = (samples) => {
  if (samples.length === 0 || samples.some((value) => !Number.isFinite(value)))
    throw new RangeError("A summary needs finite samples.");
  const sorted = samples.toSorted((left, right) => left - right);
  const count = sorted.length;
  const mean = sorted.reduce((total, value) => total + value, 0) / count;
  const squares = sorted.reduce(
    (total, value) => total + (value - mean) ** 2,
    0,
  );
  const middle = Math.floor(count / 2);
  const median =
    count % 2 === 1
      ? (sorted[middle] ?? Number.NaN)
      : ((sorted[middle - 1] ?? Number.NaN) + (sorted[middle] ?? Number.NaN)) /
        2;
  return {
    count,
    max: sorted.at(-1) ?? Number.NaN,
    mean,
    median,
    min: sorted[0] ?? Number.NaN,
    p95: nearestRank(sorted, 0.95),
    standardDeviation: count < 2 ? 0 : Math.sqrt(squares / (count - 1)),
  };
};

const lanczos = [
  676.520_368_121_885_1, -1259.139_216_722_402_8, 771.323_428_777_653_1,
  -176.615_029_162_140_6, 12.507_343_278_686_905, -0.138_571_095_265_720_12,
  9.984_369_578_019_572e-6, 1.505_632_735_149_311_6e-7,
];

/** The natural logarithm of the gamma function (Lanczos, g = 7). @param {number} value @returns {number} */
const logGamma = (value) => {
  if (value < 0.5) {
    return (
      Math.log(Math.PI / Math.abs(Math.sin(Math.PI * value))) -
      logGamma(1 - value)
    );
  }
  const shifted = value - 1;
  const series = lanczos.reduce(
    (total, coefficient, index) => total + coefficient / (shifted + index + 1),
    0.999_999_999_999_809_9,
  );
  const base = shifted + lanczos.length - 0.5;
  return (
    0.5 * Math.log(2 * Math.PI) +
    (shifted + 0.5) * Math.log(base) -
    base +
    Math.log(series)
  );
};

const tiny = 1e-300;

/** @param {number} value */
const notTiny = (value) => (Math.abs(value) < tiny ? tiny : value);

/**
 * @typedef {Readonly<{ c: number; d: number; fraction: number }>} LentzState
 */

/**
 * One even and one odd step of the incomplete beta continued fraction
 * (modified Lentz), repeated until a step changes nothing.
 * @param {Readonly<{ a: number; b: number; m: number; state: LentzState; x: number }>} input
 * @returns {number}
 */
const lentzStep = ({ a, b, m, state, x }) => {
  const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
  const evenD = 1 / notTiny(1 + even * state.d);
  const evenC = notTiny(1 + even / state.c);
  const odd = -((a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
  const d = 1 / notTiny(1 + odd * evenD);
  const c = notTiny(1 + odd / evenC);
  const step = d * c;
  const fraction = state.fraction * evenD * evenC * step;
  return Math.abs(step - 1) < 1e-14 || m >= 300
    ? fraction
    : lentzStep({ a, b, m: m + 1, state: { c, d, fraction }, x });
};

/** @param {number} x @param {number} a @param {number} b */
const betaFraction = (x, a, b) => {
  const d = 1 / notTiny(1 - ((a + b) * x) / (a + 1));
  return lentzStep({ a, b, m: 1, state: { c: 1, d, fraction: d }, x });
};

/**
 * The regularized incomplete beta function I_x(a, b).
 * @param {number} x @param {number} a @param {number} b
 * @returns {number}
 */
const regularizedBeta = (x, a, b) => {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(
    logGamma(a + b) -
      logGamma(a) -
      logGamma(b) +
      a * Math.log(x) +
      b * Math.log(1 - x),
  );
  return x < (a + 1) / (a + b + 2)
    ? (front * betaFraction(x, a, b)) / a
    : 1 - (front * betaFraction(1 - x, b, a)) / b;
};

/**
 * The two-sided p-value of Student's t statistic.
 * @param {number} t @param {number} degreesOfFreedom
 */
export const twoSidedPValue = (t, degreesOfFreedom) =>
  Number.isFinite(t)
    ? regularizedBeta(
        degreesOfFreedom / (degreesOfFreedom + t * t),
        degreesOfFreedom / 2,
        0.5,
      )
    : 0;

/**
 * The t value whose two-sided tail probability is `1 - confidence`, by
 * bisection on the p-value.
 * @param {number} confidence @param {number} degreesOfFreedom
 */
export const criticalT = (confidence, degreesOfFreedom) => {
  const target = 1 - confidence;
  /** @param {number} low @param {number} high @param {number} remaining @returns {number} */
  const bisect = (low, high, remaining) => {
    const middle = (low + high) / 2;
    if (remaining === 0) return middle;
    return twoSidedPValue(middle, degreesOfFreedom) > target
      ? bisect(middle, high, remaining - 1)
      : bisect(low, middle, remaining - 1);
  };
  return bisect(0, 1e6, 200);
};

/**
 * The standard error of the difference of means and its Welch–Satterthwaite
 * degrees of freedom.
 * @param {Summary} left @param {Summary} right
 */
const welchError = (left, right) => {
  const leftVariance = left.standardDeviation ** 2 / left.count;
  const rightVariance = right.standardDeviation ** 2 / right.count;
  const standardError = Math.sqrt(leftVariance + rightVariance);
  const degreesOfFreedom =
    standardError === 0
      ? left.count + right.count - 2
      : (leftVariance + rightVariance) ** 2 /
        (leftVariance ** 2 / (left.count - 1) +
          rightVariance ** 2 / (right.count - 1));
  return { degreesOfFreedom, standardError };
};

/**
 * Welch's t-test of `head` against `base`, with the confidence interval of
 * `mean(head) - mean(base)`. Each side needs at least two samples.
 * @param {ReadonlyArray<number>} base @param {ReadonlyArray<number>} head
 * @param {number} [confidence]
 * @returns {MeanComparison}
 */
export const compareMeans = (base, head, confidence = 0.95) => {
  if (base.length < 2 || head.length < 2) {
    throw new RangeError("Welch's t-test needs two samples on each side.");
  }
  const left = summarize(base);
  const right = summarize(head);
  const { degreesOfFreedom, standardError } = welchError(left, right);
  const difference = right.mean - left.mean;
  if (standardError === 0) {
    const pValue = difference === 0 ? 1 : 0;
    const bounds = { lower: difference, upper: difference };
    return { degreesOfFreedom, difference, pValue, ...bounds };
  }
  const margin = criticalT(confidence, degreesOfFreedom) * standardError;
  return {
    degreesOfFreedom,
    difference,
    lower: difference - margin,
    pValue: twoSidedPValue(difference / standardError, degreesOfFreedom),
    upper: difference + margin,
  };
};

/**
 * Significance stars as Node.js prints them: `***` below 0.001, `**` below
 * 0.01, `*` below 0.05.
 * @param {number} pValue
 */
export const stars = (pValue) => {
  if (pValue < 0.001) return "***";
  if (pValue < 0.01) return "**";
  return pValue < 0.05 ? "*" : "";
};
