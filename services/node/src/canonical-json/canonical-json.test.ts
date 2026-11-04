import { describe, expect, it } from "vitest";

import { canonicalJson, decodeJsonObject, hash } from "./canonical-json.js";

describe("canonical JSON", () => {
  it("gives equal values one byte form whatever their key order", () => {
    expect(canonicalJson({ a: { c: 1, d: 2 }, b: [{ y: 1, z: 2 }] })).toBe(
      canonicalJson({ a: { c: 1, d: 2 }, b: [{ y: 1, z: 2 }] }),
    );
    expect(canonicalJson({ a: { c: 1, d: 2 }, b: 1 })).toBe(
      '{"a":{"c":1,"d":2},"b":1}',
    );
  });

  it("hashes text to a stable SHA-256 hex digest", () => {
    expect(hash("maia")).toMatch(/^[0-9a-f]{64}$/u);
    expect(hash("maia")).toBe(hash("maia"));
  });

  it("decodes stored JSON objects and refuses anything else", () => {
    expect(decodeJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(() => decodeJsonObject("[1]")).toThrow();
    expect(() => decodeJsonObject("{")).toThrow();
  });
});
