import { describe, expect, it } from "vitest";

import { formatInstant } from "./instant";

describe("an instant as a person reads it", () => {
  it("shows a UTC instant to the minute", () => {
    expect(formatInstant("2026-11-24T15:03:22.123Z")).toBe(
      "2026-11-24 15:03 UTC",
    );
    expect(formatInstant("2026-11-24T15:03:00Z")).toBe("2026-11-24 15:03 UTC");
  });

  it("leaves a string that is no UTC instant as the Node gave it", () => {
    expect(formatInstant("2026-11-24T15:03:22+02:00")).toBe(
      "2026-11-24T15:03:22+02:00",
    );
    expect(formatInstant("yesterday")).toBe("yesterday");
  });
});
