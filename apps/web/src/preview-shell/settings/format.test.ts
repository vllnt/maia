import { describe, expect, it } from "vitest";

import {
  countText,
  formatInstant,
  percentText,
  relativeText,
  shortId,
  spanText,
} from "./format";

const NOW = Date.parse("2026-11-25T22:00:00Z");

describe("formatInstant", () => {
  it("writes an instant in UTC with a padded clock", () => {
    expect(formatInstant("2026-11-05T09:04:00Z")).toBe("5 Nov 2026, 09:04 UTC");
    expect(formatInstant("2026-12-31T23:59:59.999Z")).toBe(
      "31 Dec 2026, 23:59 UTC",
    );
  });

  it("converts an offset to UTC", () => {
    expect(formatInstant("2026-11-25T23:30:00+02:00")).toBe(
      "25 Nov 2026, 21:30 UTC",
    );
  });

  it("says so when the instant is unreadable", () => {
    expect(formatInstant("not a time")).toBe("Unknown time");
    expect(formatInstant("")).toBe("Unknown time");
  });
});

describe("spanText", () => {
  it("uses the largest whole unit, rounding down", () => {
    expect(spanText(59_999)).toBe("now");
    expect(spanText(60_000)).toBe("1m");
    expect(spanText(59 * 60_000 + 59_000)).toBe("59m");
    expect(spanText(60 * 60_000)).toBe("1h");
    expect(spanText(23 * 3_600_000 + 3_599_000)).toBe("23h");
    expect(spanText(24 * 3_600_000)).toBe("1d");
    expect(spanText(49 * 3_600_000)).toBe("2d");
  });

  it("reads a negative span as its length", () => {
    expect(spanText(-2 * 3_600_000)).toBe("2h");
  });
});

describe("relativeText", () => {
  it("points forward and back from the clock", () => {
    expect(relativeText("2026-11-26T09:34:00Z", NOW)).toBe("in 11h");
    expect(relativeText("2026-11-25T20:00:00Z", NOW)).toBe("2h ago");
    expect(relativeText("2026-11-20T22:00:00Z", NOW)).toBe("5d ago");
  });

  it("says now inside a minute either way", () => {
    expect(relativeText("2026-11-25T22:00:30Z", NOW)).toBe("now");
    expect(relativeText("2026-11-25T21:59:45Z", NOW)).toBe("now");
  });

  it("gives nothing for an unreadable instant", () => {
    expect(relativeText("soon", NOW)).toBeUndefined();
  });
});

describe("percentText", () => {
  it("keeps a tenth and drops a trailing zero", () => {
    expect(percentText(64)).toBe("64%");
    expect(percentText(12.34)).toBe("12.3%");
    expect(percentText(0)).toBe("0%");
    expect(percentText(100)).toBe("100%");
  });
});

describe("countText", () => {
  it("uses the singular for one and the plural for every other count", () => {
    expect(countText(1, "Agent", "Agents")).toBe("1 Agent");
    expect(countText(0, "Agent", "Agents")).toBe("0 Agents");
    expect(countText(4, "Agent", "Agents")).toBe("4 Agents");
  });
});

describe("shortId", () => {
  it("cuts a long id and keeps a short one whole", () => {
    expect(shortId("client_3b7e91c0a4f2")).toBe("client_3b7e91…");
    expect(shortId("client_3b7e91")).toBe("client_3b7e91");
    expect(shortId("abcdef", 3)).toBe("abc…");
  });
});
