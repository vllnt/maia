import { describe, expect, it } from "vitest";

import { rowOverheadBytes } from "./row-overhead.js";

describe("rowOverheadBytes", () => {
  it("is a positive whole number of bytes", () => {
    expect(Number.isInteger(rowOverheadBytes)).toBe(true);
    expect(rowOverheadBytes).toBeGreaterThan(0);
  });
});
