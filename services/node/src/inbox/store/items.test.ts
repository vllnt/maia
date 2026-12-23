import { describe, expect, it } from "vitest";

import { hash } from "./items.js";

describe("hash", () => {
  it("gives equal values the same SHA-256 digest", () => {
    expect(hash({ a: 1, b: ["x"] })).toBe(hash({ a: 1, b: ["x"] }));
    expect(hash("text")).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("gives different values different digests", () => {
    expect(hash({ a: 1 })).not.toBe(hash({ a: 2 }));
  });
});
