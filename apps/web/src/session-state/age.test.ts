import { describe, expect, it } from "vitest";

import { relativeAge, spanText } from "./age";

const NOW = Date.parse("2026-11-23T12:00:00.000Z");

const ago = (milliseconds: number) =>
  new Date(NOW - milliseconds).toISOString();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("relativeAge", () => {
  it.each([
    [0, "now"],
    [59_999, "now"],
    [MINUTE, "1m"],
    [19 * MINUTE, "19m"],
    [59 * MINUTE, "59m"],
    [HOUR, "1h"],
    [12 * HOUR + 30 * MINUTE, "12h"],
    [DAY, "1d"],
    [3 * DAY, "3d"],
    [7 * DAY, "1w"],
    [15 * DAY, "2w"],
  ])("reads %i ms as %s", (elapsed, label) => {
    expect(relativeAge(ago(elapsed), NOW)).toBe(label);
  });

  it("reads an instant ahead of the clock as now", () => {
    expect(relativeAge(ago(-5 * MINUTE), NOW)).toBe("now");
  });

  it("reads a value that is not an instant as empty", () => {
    expect(relativeAge("", NOW)).toBe("");
    expect(relativeAge("yesterday", NOW)).toBe("");
  });
});

describe("spanText", () => {
  it.each([
    [-5 * MINUTE, "now"],
    [0, "now"],
    [59_999, "now"],
    [MINUTE, "1m"],
    [3 * HOUR, "3h"],
    [2 * DAY, "2d"],
    [15 * DAY, "2w"],
  ])("reads %i ms as %s", (span, label) => {
    expect(spanText(span)).toBe(label);
  });
});
