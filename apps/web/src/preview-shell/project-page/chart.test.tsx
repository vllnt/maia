import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Chart, scaleOf } from "./chart";

describe("a chart's scale", () => {
  it("places values from the lowest at 0 to the highest at 1", () => {
    const scale = scaleOf([2, 4, 6]);
    expect([2, 4, 6].map(scale)).toEqual([0, 0.5, 1]);
  });

  it("puts a flat or single-point series in the middle, never NaN", () => {
    expect([7, 7].map(scaleOf([7, 7]))).toEqual([0.5, 0.5]);
    expect(scaleOf([3])(3)).toBe(0.5);
  });

  it("keeps the extreme doubles finite and the tiny ones apart", () => {
    const values = [-Number.MAX_VALUE, 0, Number.MAX_VALUE];
    expect(values.map(scaleOf(values))).toEqual([0, 0.5, 1]);
    const tiny = [0, Number.MIN_VALUE];
    expect(tiny.map(scaleOf(tiny))).toEqual([0, 1]);
  });
});

describe("a chart", () => {
  it("draws a single-point line series as a visible dot", () => {
    const html = renderToStaticMarkup(
      <Chart
        body={{
          kind: "line",
          series: [{ label: "Builds", points: [4] }],
          summary: "One build so far.",
        }}
      />,
    );
    expect(html).toMatch(/<circle [^>]*cx="150" cy="50"/u);
    expect(html).not.toContain("<polyline");
  });
});
