import { Option } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { removeRoot } from "../testing/fixture.js";

import { boundedPatch } from "./diff.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeRoot));
});

describe("coding Session diff parsing", () => {
  it("bounds a patch at a line break within 48 KiB", () => {
    const line = `${"é".repeat(40)}\n`;
    const large = line.repeat(1000);
    const bounded = boundedPatch(Option.some(large));
    expect(bounded.patchTruncated).toBe(true);
    expect(bounded.patch?.endsWith("\n")).toBe(true);
    expect(Buffer.byteLength(bounded.patch ?? "", "utf8")).toBeLessThanOrEqual(
      48 * 1024,
    );
    expect(boundedPatch(Option.some("small\n"))).toEqual({ patch: "small\n" });
    expect(boundedPatch(Option.none())).toEqual({
      patch: "",
      patchTruncated: true,
    });
  });
});
