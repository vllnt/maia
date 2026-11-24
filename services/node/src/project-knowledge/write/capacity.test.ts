import {
  MAX_PROJECT_KNOWLEDGE_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILES,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { projectedKnowledge } from "./capacity.js";

const files = (count: number, bytes: number, prefix = "f") =>
  Array.from({ length: count }, (_, index) => ({
    bytes,
    path: `${prefix}${String(index)}.md`,
  }));

describe("projectedKnowledge", () => {
  it("counts what the set holds once the new files land", () => {
    expect(
      projectedKnowledge(files(2, 10), [{ bytes: 5, path: "new.md" }]),
    ).toEqual({ fileCount: 3, replaced: 0, totalBytes: 25 });
  });

  it("replaces a stored path instead of adding to it", () => {
    expect(
      projectedKnowledge(files(2, 10), [{ bytes: 3, path: "f0.md" }]),
    ).toEqual({ fileCount: 2, replaced: 1, totalBytes: 13 });
  });

  it("accepts a file at the per-file cap and refuses one byte more, naming the cap and the file", () => {
    expect(() =>
      projectedKnowledge(
        [],
        [{ bytes: MAX_PROJECT_KNOWLEDGE_FILE_BYTES, path: "limit.md" }],
      ),
    ).not.toThrow();
    expect(() =>
      projectedKnowledge(
        [],
        [{ bytes: MAX_PROJECT_KNOWLEDGE_FILE_BYTES + 1, path: "big.md" }],
      ),
    ).toThrow(/big\.md.*1048577 bytes.*per-file cap.*1 MiB/u);
  });

  it("accepts the file cap and refuses one file more, naming the cap", () => {
    expect(
      projectedKnowledge([], files(MAX_PROJECT_KNOWLEDGE_FILES, 1)).fileCount,
    ).toBe(MAX_PROJECT_KNOWLEDGE_FILES);
    expect(() =>
      projectedKnowledge([], files(MAX_PROJECT_KNOWLEDGE_FILES + 1, 1)),
    ).toThrow(/257 files.*cap of 256 files/u);
  });

  it("counts a stored file toward the file cap but not a file it replaces", () => {
    const stored = files(MAX_PROJECT_KNOWLEDGE_FILES, 1);
    expect(() =>
      projectedKnowledge(stored, [{ bytes: 2, path: "f0.md" }]),
    ).not.toThrow();
    expect(() =>
      projectedKnowledge(stored, [{ bytes: 1, path: "extra.md" }]),
    ).toThrow(/cap of 256 files/u);
  });

  it("accepts the byte cap and refuses one byte more, naming the cap", () => {
    const sixteen = files(16, MAX_PROJECT_KNOWLEDGE_FILE_BYTES);
    expect(projectedKnowledge([], sixteen).totalBytes).toBe(
      MAX_PROJECT_KNOWLEDGE_BYTES,
    );
    expect(() =>
      projectedKnowledge(sixteen, [{ bytes: 1, path: "extra.md" }]),
    ).toThrow(/16777217 bytes.*per-Project cap.*16 MiB/u);
  });

  it("frees the bytes of a replaced file before it counts the new ones", () => {
    const sixteen = files(16, MAX_PROJECT_KNOWLEDGE_FILE_BYTES);
    expect(() =>
      projectedKnowledge(sixteen, [{ bytes: 1, path: "f0.md" }]),
    ).not.toThrow();
  });
});
