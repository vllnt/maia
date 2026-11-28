import { describe, expect, it } from "vitest";

import { stepTo } from "./keys";

describe("stepTo", () => {
  it("moves up and down by one", () => {
    expect(stepTo("ArrowUp", 2, 5)).toBe(1);
    expect(stepTo("ArrowDown", 2, 5)).toBe(3);
  });

  it("moves nowhere past either end or for another key", () => {
    expect(stepTo("ArrowUp", 0, 5)).toBeUndefined();
    expect(stepTo("ArrowDown", 4, 5)).toBeUndefined();
    expect(stepTo("Home", 2, 5)).toBeUndefined();
  });
});
