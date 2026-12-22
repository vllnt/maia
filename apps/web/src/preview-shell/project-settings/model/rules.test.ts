import { describe, expect, it } from "vitest";

import {
  changeLinesOf,
  instructionsErrorOf,
  MAX_PROJECT_INSTRUCTIONS_BYTES,
  sizeOf,
} from "./rules";

describe("instructions", () => {
  it("accepts 16384 bytes and refuses one more, counting bytes not characters", () => {
    expect(
      instructionsErrorOf("a".repeat(MAX_PROJECT_INSTRUCTIONS_BYTES)),
    ).toBeUndefined();
    expect(
      instructionsErrorOf("é".repeat(MAX_PROJECT_INSTRUCTIONS_BYTES / 2 + 1)),
    ).toBe("The instructions are 16386 bytes; the limit is 16384.");
  });

  it("previews a change as kept, removed and added lines", () => {
    expect(
      changeLinesOf("one\ntwo\nthree", "one\n2\nthree").map(
        ({ kind, text }) => `${kind}:${text}`,
      ),
    ).toEqual(["kept:one", "removed:two", "added:2", "kept:three"]);
    expect(changeLinesOf("", "first line").map(({ kind }) => kind)).toEqual([
      "removed",
      "added",
    ]);
    const lines = changeLinesOf("a\na\na", "a\nb\na\na");
    expect(lines.filter(({ kind }) => kind === "added")).toHaveLength(1);
    expect(new Set(lines.map(({ id }) => id)).size).toBe(lines.length);
  });
});

describe("knowledge files", () => {
  it("reads sizes in powers of 1024", () => {
    expect([512, 18_432, 629_146, 16_777_216].map(sizeOf)).toEqual([
      "512 B",
      "18 KB",
      "614 KB",
      "16 MB",
    ]);
  });
});
