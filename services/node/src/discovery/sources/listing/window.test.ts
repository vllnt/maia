import { describe, expect, it } from "vitest";

import { cutWindow, filled, follows } from "./window.js";

type Row = { readonly key: string; readonly time: number };
const row = (time: number, key = "k"): Row => ({ key, time });
const cut = (rows: Row[], limit: number, more = false) =>
  cutWindow(rows, { limit, more, positionOf: (item) => item });

describe("cutting a listing window", () => {
  it("keeps every row, in order, when the window fits", () => {
    expect(cut([row(3, "a"), row(5, "a"), row(4, "a")], 3)).toEqual({
      kept: [row(5, "a"), row(4, "a"), row(3, "a")],
    });
  });

  it("splits a tie group by key and resumes after the last row kept", () => {
    const rows = [row(7, "c"), row(7, "a"), row(7, "b"), row(6, "a")];
    expect(cut(rows, 2)).toEqual({
      kept: [row(7, "a"), row(7, "b")],
      resumeAfter: row(7, "b"),
    });
  });

  it("cuts a window the store says continues, even when it fits", () => {
    expect(cut([row(9), row(8)], 5, true)).toEqual({
      kept: [row(9), row(8)],
      resumeAfter: row(8),
    });
  });

  it("ends the walk when nothing was readable", () => {
    expect(cut([], 5, true)).toEqual({
      kept: [],
      resumeAfter: { key: "", time: 0 },
    });
  });
});

describe("a window position", () => {
  it("admits older rows and later keys at the same time", () => {
    const position = row(7, "m");
    expect(follows(position, 6, "a")).toBe(true);
    expect(follows(position, 7, "n")).toBe(true);
    expect(follows(position, 7, "m")).toBe(false);
    expect(follows(position, 8, "z")).toBe(false);
    expect(follows(undefined, 8, "z")).toBe(true);
  });

  it("is filled once the limit is read and the tail is older than the limit row", () => {
    expect(filled([9, 8, 7], 3, 7)).toBe(false);
    expect(filled([9, 8, 7], 3, 6)).toBe(true);
    expect(filled([9, 8], 3, 1)).toBe(false);
  });
});
