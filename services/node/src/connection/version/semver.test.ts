import { describe, expect, it } from "vitest";

import { isNewer } from "./semver.js";

describe("semantic version precedence", () => {
  it("orders versions by their precedence, prereleases included", () => {
    const newer = [
      ["1.2.3", "1.2.3-beta.1"],
      ["1.2.3-beta.2", "1.2.3-beta.1"],
      ["1.2.3-beta.10", "1.2.3-beta.2"],
      ["1.2.3-beta", "1.2.3-alpha"],
      ["1.2.3-beta.1", "1.2.3-beta"],
      ["1.2.3-alpha", "1.2.3-1"],
      ["1.2.4-rc.1", "1.2.3"],
      ["1.10.0", "1.9.9"],
      ["1.0.0-01a", "1.0.0-0"],
      ["1.0.0-a-b", "1.0.0-a"],
    ] as const;
    const notNewer = [
      ["1.2.3-beta.1", "1.2.3"],
      ["1.2.3", "1.2.3"],
      ["1.2.3-beta.1", "1.2.3-beta.1"],
      ["1.2.3-1", "1.2.3-alpha"],
      ["1.2.3+build.5", "1.2.3"],
      ["1.2.3", "1.2.3+build.5"],
      ["1.2.2", "1.2.3"],
      ["latest", "1.2.3"],
      ["1.2.3", "unknown"],
    ] as const;
    expect(newer.filter(([next, current]) => !isNewer(next, current))).toEqual(
      [],
    );
    expect(
      notNewer.filter(([next, current]) => isNewer(next, current)),
    ).toEqual([]);
  });

  it("compares every digit of a number, past what a float holds", () => {
    const big = "9007199254740992";
    const next = "9007199254740993";
    expect([
      isNewer(`1.0.0-${next}`, `1.0.0-${big}`),
      isNewer(`${next}.0.0`, `${big}.0.0`),
      isNewer(`1.${next}.0`, `1.${big}.0`),
      isNewer("1.0.0-10", "1.0.0-9"),
    ]).toEqual([true, true, true, true]);
    expect([
      isNewer(`1.0.0-${big}`, `1.0.0-${next}`),
      isNewer(`1.0.0-${big}`, `1.0.0-${big}`),
      isNewer(`${big}.0.0`, `${next}.0.0`),
    ]).toEqual([false, false, false]);
  });

  it("never proposes a version outside the SemVer grammar", () => {
    const malformed = [
      "01.0.0",
      "1.00.0",
      "1.0.00",
      "2.0.0garbage",
      "1.0",
      "1.0.0.1",
      "v1.0.0",
      "1.0.0-",
      "1.0.0-a..b",
      "1.0.0-02",
      "1.0.0+",
      "1.0.0+a..b",
    ];
    expect(malformed.filter((version) => isNewer(version, "0.9.0"))).toEqual(
      [],
    );
    expect(malformed.filter((version) => isNewer("9.0.0", version))).toEqual(
      [],
    );
    expect(isNewer("1.0.0-02", "1.0.0-1")).toBe(false);
    expect(isNewer("1.0.0-2", "1.0.0-01")).toBe(false);
  });
});
