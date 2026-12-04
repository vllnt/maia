import { describe, expect, it } from "vitest";

import { eligibleRelease } from "./release.js";

const now = new Date("2026-12-04T12:00:00.000Z");
const times = {
  "2.1.9": "2026-11-01T10:00:00.000Z",
  "2.1.10": "2026-11-20T10:00:00.000Z",
  "2.1.11": "2026-11-30T10:00:00.000Z",
  "2.2.0-beta.1": "2026-11-02T10:00:00.000Z",
  created: "2020-01-01T00:00:00.000Z",
  modified: "2026-12-04T11:00:00.000Z",
};

describe("eligibleRelease", () => {
  it("picks the newest stable release at least 7 days old, by version order", () => {
    expect(eligibleRelease(times, now)).toEqual({
      publishedAt: "2026-11-20T10:00:00.000Z",
      version: "2.1.10",
    });
  });

  it("a release exactly 7 days old counts; a younger one waits", () => {
    const edge = { "1.0.0": "2026-11-27T12:00:00.000Z" };
    expect(eligibleRelease(edge, now)?.version).toBe("1.0.0");
    expect(eligibleRelease({ "1.0.0": "2026-11-27T12:00:01.000Z" }, now)).toBe(
      undefined,
    );
  });

  it("an update needs a newer release; none newer means no release", () => {
    expect(eligibleRelease(times, now, "2.1.9")?.version).toBe("2.1.10");
    expect(eligibleRelease(times, now, "2.1.10")).toBe(undefined);
    expect(eligibleRelease({}, now)).toBe(undefined);
  });

  it("prereleases, unreadable dates and the registry's own keys never count", () => {
    expect(
      eligibleRelease(
        {
          "3.0.0": "not a date",
          "3.0.0-rc.1": "2026-01-01T00:00:00.000Z",
          created: "2020-01-01T00:00:00.000Z",
        },
        now,
      ),
    ).toBe(undefined);
  });
});
