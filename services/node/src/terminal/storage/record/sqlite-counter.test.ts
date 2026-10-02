import { describe, expect, it } from "vitest";

import {
  advanceLiveTerminalSqliteInteger,
  MAX_SIGNED_SQLITE_INTEGER,
  nextLiveTerminalBoundedSequence,
} from "./sqlite-counter.js";

describe("live Terminal SQLite counters", () => {
  it("advances exact values above Number.MAX_SAFE_INTEGER without loss", () => {
    expect(advanceLiveTerminalSqliteInteger("9007199254740992")).toBe(
      9_007_199_254_740_993n,
    );
    expect(
      advanceLiveTerminalSqliteInteger(String(MAX_SIGNED_SQLITE_INTEGER - 1n)),
    ).toBe(MAX_SIGNED_SQLITE_INTEGER);
    expect(
      advanceLiveTerminalSqliteInteger(
        String(MAX_SIGNED_SQLITE_INTEGER - 2n),
        2,
      ),
    ).toBe(MAX_SIGNED_SQLITE_INTEGER);
  });

  it("fails closed at exhaustion and for out-of-range persisted values", () => {
    expect(() =>
      advanceLiveTerminalSqliteInteger(MAX_SIGNED_SQLITE_INTEGER),
    ).toThrow(expect.objectContaining({ code: "saturated" }));
    expect(() =>
      advanceLiveTerminalSqliteInteger(MAX_SIGNED_SQLITE_INTEGER - 1n, 2),
    ).toThrow(expect.objectContaining({ code: "saturated" }));
    expect(() =>
      advanceLiveTerminalSqliteInteger(MAX_SIGNED_SQLITE_INTEGER + 1n),
    ).toThrow(expect.objectContaining({ code: "storage_corrupt" }));
  });

  it("converts only sequences proven within their protocol maximum", () => {
    expect(nextLiveTerminalBoundedSequence("2147483646", 2_147_483_647)).toBe(
      2_147_483_647,
    );
    expect(() =>
      nextLiveTerminalBoundedSequence("2147483647", 2_147_483_647),
    ).toThrow(expect.objectContaining({ code: "saturated" }));
  });
});
