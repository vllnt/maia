import { describe, expect, it } from "vitest";

import { asciiBar } from "./bar";

describe("asciiBar", () => {
  it("fills cells in proportion to the ratio", () => {
    expect(asciiBar(0.3)).toBe("███░░░░░░░");
    expect(asciiBar(0.5, 4)).toBe("██░░");
  });

  it("clamps out-of-range and non-finite ratios", () => {
    expect(asciiBar(-1, 4)).toBe("░░░░");
    expect(asciiBar(2, 4)).toBe("████");
    expect(asciiBar(Number.NaN, 4)).toBe("░░░░");
    expect(asciiBar(Number.POSITIVE_INFINITY, 4)).toBe("████");
  });

  it("draws nothing for a zero or negative width", () => {
    expect(asciiBar(0.5, 0)).toBe("");
    expect(asciiBar(0.5, -3)).toBe("");
  });
});
