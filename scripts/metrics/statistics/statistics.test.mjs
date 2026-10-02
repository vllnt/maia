import assert from "node:assert/strict";
import test from "node:test";

import {
  compareMeans,
  criticalT,
  stars,
  summarize,
  twoSidedPValue,
} from "./statistics.mjs";

/** @param {number} actual @param {number} expected @param {number} tolerance */
const near = (actual, expected, tolerance) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${String(actual)} is not within ${String(tolerance)} of ${String(expected)}`,
  );
};

void test("summarizes samples with the median, nearest-rank p95 and sample deviation", () => {
  assert.deepEqual(summarize([3, 1, 2]), {
    count: 3,
    max: 3,
    mean: 2,
    median: 2,
    min: 1,
    p95: 3,
    standardDeviation: 1,
  });
  assert.equal(summarize([4, 1, 3, 2]).median, 2.5);
  assert.equal(summarize([7]).standardDeviation, 0);
  const hundred = Array.from({ length: 100 }, (_, index) => index + 1);
  assert.equal(summarize(hundred).p95, 95);
  assert.throws(() => summarize([]), RangeError);
  assert.throws(() => summarize([1, Number.NaN]), RangeError);
});

void test("matches Student's t table values", () => {
  // Two-sided critical values from any t table.
  near(criticalT(0.95, 1), 12.7062, 1e-4);
  near(criticalT(0.95, 8), 2.306, 1e-3);
  near(criticalT(0.95, 10), 2.2281, 1e-4);
  near(criticalT(0.99, 10), 3.1693, 1e-4);
  near(criticalT(0.95, 1000), 1.9623, 1e-4);
  // With one degree of freedom t is Cauchy: P(|T| > 1) = 0.5.
  near(twoSidedPValue(1, 1), 0.5, 1e-12);
  near(twoSidedPValue(2.228_138_85, 10), 0.05, 1e-8);
  assert.equal(twoSidedPValue(0, 5), 1);
  assert.equal(twoSidedPValue(Number.POSITIVE_INFINITY, 5), 0);
});

void test("Welch's t-test gives the hand-computed statistic, p-value and interval", () => {
  // Means 3 and 8, both variances 2.5: standard error 1, t = 5, df = 8.
  // The p-value agrees with a Simpson integration of the t density.
  const result = compareMeans([1, 2, 3, 4, 5], [6, 7, 8, 9, 10]);
  assert.equal(result.difference, 5);
  near(result.degreesOfFreedom, 8, 1e-12);
  near(result.pValue, 0.001_052_826, 1e-8);
  near(result.lower, 5 - 2.306_004, 1e-5);
  near(result.upper, 5 + 2.306_004, 1e-5);
  assert.equal(stars(result.pValue), "**");
});

void test("handles identical, constant and too-small sample sets", () => {
  const same = compareMeans([10, 11, 12], [10, 11, 12]);
  assert.equal(same.difference, 0);
  near(same.pValue, 1, 1e-12);
  assert.ok(same.lower < 0 && same.upper > 0);
  assert.deepEqual(compareMeans([2, 2], [2, 2]), {
    degreesOfFreedom: 2,
    difference: 0,
    lower: 0,
    pValue: 1,
    upper: 0,
  });
  assert.equal(compareMeans([2, 2], [3, 3]).pValue, 0);
  assert.throws(() => compareMeans([1], [1, 2]), RangeError);
});

void test("prints Node.js-style significance stars", () => {
  assert.deepEqual(
    [0.0005, 0.005, 0.03, 0.2].map((value) => stars(value)),
    ["***", "**", "*", ""],
  );
});
