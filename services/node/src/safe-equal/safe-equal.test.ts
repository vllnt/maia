import { describe, expect, it } from "vitest";

import { safeEqual } from "./safe-equal.js";

describe("safeEqual", () => {
  it("compares bytes and text by their UTF-8 bytes", () => {
    expect(safeEqual("proof", "proof")).toBe(true);
    expect(safeEqual("proof", "pro0f")).toBe(false);
    expect(safeEqual(Buffer.from("proof"), "proof")).toBe(true);
    expect(safeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(
      false,
    );
  });

  it("returns false for a length mismatch instead of throwing", () => {
    expect(safeEqual("short", "longer")).toBe(false);
    expect(safeEqual(new Uint8Array(32), new Uint8Array(31))).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });

  it("treats text of equal character length but unequal byte length as unequal", () => {
    // "é" is one UTF-16 unit and two UTF-8 bytes: a check of `.length`
    // passes, and a raw timingSafeEqual on the bytes would throw.
    expect("é".length).toBe("e".length);
    expect(safeEqual("é", "e")).toBe(false);
  });
});
