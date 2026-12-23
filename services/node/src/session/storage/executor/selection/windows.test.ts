import { describe, expect, it } from "vitest";

import { decodeCount, PENDING_START_MINUTES, pendingSince } from "./windows.js";

describe("pendingSince", () => {
  it("goes back by the pending start window", () => {
    expect(pendingSince("2026-01-01T01:00:00.000Z")).toBe(
      new Date(
        Date.parse("2026-01-01T01:00:00.000Z") - PENDING_START_MINUTES * 60_000,
      ).toISOString(),
    );
    expect(pendingSince("2026-01-01T00:10:00.000Z")).toBe(
      "2026-01-01T00:00:00.000Z",
    );
  });
});

describe("decodeCount", () => {
  it("reads the value column of a count row", () => {
    expect(decodeCount({ value: 3 })).toEqual({ value: 3 });
  });

  it("refuses a row without a numeric value", () => {
    expect(() => decodeCount({ value: "3" })).toThrow();
  });
});
