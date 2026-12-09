import { describe, expect, it } from "vitest";

import { scaleOf } from "./chart";

describe("a chart's scale", () => {
  it("places values from the lowest at 0 to the highest at 1", () => {
    const scale = scaleOf([2, 4, 6]);
    expect([2, 4, 6].map(scale)).toEqual([0, 0.5, 1]);
  });

  it("puts a flat or single-point series in the middle, never NaN", () => {
    expect([7, 7].map(scaleOf([7, 7]))).toEqual([0.5, 0.5]);
    expect(scaleOf([3])(3)).toBe(0.5);
  });

  it("keeps the extreme doubles finite", () => {
    const values = [-Number.MAX_VALUE, 0, Number.MAX_VALUE];
    expect(values.map(scaleOf(values))).toEqual([0, 0.5, 1]);
    const tiny = [Number.MIN_VALUE, 2 * Number.MIN_VALUE];
    expect(tiny.map(scaleOf(tiny)).every(Number.isFinite)).toBe(true);
  });
});
