import { describe, expect, it } from "vitest";

import { usageLimitBackoff, usageLimitWakeAt } from "./storage.js";

describe("provider usage limit scheduling", () => {
  it("follows a future provider reset and bounds probes when the window is unknown or past", () => {
    const now = "2026-01-01T00:00:00.000Z";
    const resetAt = "2026-01-01T12:00:00.000Z";
    expect(usageLimitWakeAt({ resetAt }, now, 0)).toBe(resetAt);
    expect(usageLimitWakeAt({ resetAt: now }, now, 0)).toBe(
      "2026-01-01T00:00:30.000Z",
    );
    expect(usageLimitWakeAt({}, now, 1)).toBe("2026-01-01T00:01:00.000Z");
    expect(usageLimitBackoff(100)).toBe(900_000);
  });
});
