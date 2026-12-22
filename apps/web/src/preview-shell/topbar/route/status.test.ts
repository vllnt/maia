import { describe, expect, it } from "vitest";

import { nodeDescriptionOf, toneOf, usageOf } from "./status";

describe("nodeDescriptionOf", () => {
  it.each([
    ["connected", "Connected to studio-node"],
    ["reconnecting", "Reconnecting to studio-node"],
    ["offline", "studio-node is offline"],
  ] as const)("names the Node when it is %s", (state, sentence) => {
    expect(nodeDescriptionOf({ name: "studio-node", state })).toBe(sentence);
  });
});

describe("toneOf", () => {
  it.each([
    [0, "normal"],
    [79, "normal"],
    [80, "high"],
    [99, "high"],
    [100, "full"],
  ] as const)("reads %i%% as %s", (percent, tone) => {
    expect(toneOf(percent)).toBe(tone);
  });
});

describe("usageOf", () => {
  it("shows the meter with the most used", () => {
    expect(
      usageOf([
        { icon: "alpha", id: "a", label: "Executor A", percent: 64 },
        { icon: "alpha", id: "b", label: "Executor B", percent: 81 },
      ]),
    ).toEqual({ label: "Executor B", percent: 81, tone: "high" });
  });

  it("skips a meter that reports no percent", () => {
    expect(
      usageOf([
        { icon: "alpha", id: "a", label: "Executor A", percent: 12 },
        { icon: "alpha", id: "c", label: "Executor C" },
      ]),
    ).toEqual({ label: "Executor A", percent: 12, tone: "normal" });
  });

  it("rounds and keeps the percent between 0 and 100", () => {
    expect(
      usageOf([{ icon: "alpha", id: "a", label: "A", percent: 63.6 }])?.percent,
    ).toBe(64);
    expect(
      usageOf([{ icon: "alpha", id: "a", label: "A", percent: 140 }]),
    ).toEqual({
      label: "A",
      percent: 100,
      tone: "full",
    });
    expect(
      usageOf([{ icon: "alpha", id: "a", label: "A", percent: -5 }])?.percent,
    ).toBe(0);
  });

  it("has no ring when no meter reports a percent", () => {
    expect(usageOf([])).toBeUndefined();
    expect(
      usageOf([{ icon: "alpha", id: "c", label: "Executor C" }]),
    ).toBeUndefined();
  });
});
