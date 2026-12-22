import { describe, expect, it } from "vitest";

import { moveActive, toggleSelected } from "./selection";

describe("moveActive", () => {
  it("wraps at both ends and starts from the matching end", () => {
    expect(moveActive(2, 1, 3)).toBe(0);
    expect(moveActive(0, -1, 3)).toBe(2);
    expect(moveActive(-1, 1, 3)).toBe(0);
    expect(moveActive(-1, -1, 3)).toBe(2);
  });

  it("has no active row in an empty list", () => {
    expect(moveActive(0, 1, 0)).toBe(-1);
  });
});

describe("toggleSelected", () => {
  it("toggles in a multi-select picker", () => {
    expect(toggleSelected(["a"], "b", true)).toEqual(["a", "b"]);
    expect(toggleSelected(["a", "b"], "a", true)).toEqual(["b"]);
  });

  it("replaces the selection in a single-select picker", () => {
    expect(toggleSelected(["a", "b"], "c", false)).toEqual(["c"]);
  });
});
