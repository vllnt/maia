import { describe, expect, it } from "vitest";

import {
  diffLineKindOf,
  diffTextOf,
  diffTotalsOf,
  firstLineOf,
  lineCountOf,
  numberedLinesOf,
  splitPath,
  tokensOf,
} from "./diff";

describe("diff lines", () => {
  it.each([
    ["+added", "added"],
    ["-removed", "removed"],
    [" context", "context"],
    ["", "context"],
  ] as const)("reads %j as %s", (line, kind) => {
    expect(diffLineKindOf(line)).toBe(kind);
  });

  it("drops the mark from the text", () => {
    expect(diffTextOf("+  return x;")).toBe("  return x;");
  });
});

describe("diffTotalsOf", () => {
  it("adds the counts and skips a binary file", () => {
    expect(
      diffTotalsOf([
        {
          deletions: 3,
          hunks: [],
          insertions: 7,
          path: "a",
          status: "modified",
        },
        { hunks: [], path: "logo.png", status: "added" },
        {
          deletions: 1,
          hunks: [],
          insertions: 0,
          path: "b",
          status: "modified",
        },
      ]),
    ).toEqual({ deletions: 4, insertions: 7 });
  });
});

describe("splitPath", () => {
  it("splits a path into folder and name", () => {
    expect(splitPath("src/recipes/scale.ts")).toEqual({
      folder: "src/recipes",
      name: "scale.ts",
    });
    expect(splitPath("README.md")).toEqual({ folder: "", name: "README.md" });
  });
});

describe("numberedLinesOf", () => {
  it("numbers context on both sides, removed on the old and added on the new", () => {
    expect(
      numberedLinesOf({
        header: "@@ -12,3 +14,3 @@ function main",
        lines: [" a", "-b", "+c", " d"],
      }),
    ).toEqual([
      { kind: "context", new: 14, old: 12, text: "a" },
      { kind: "removed", old: 13, text: "b" },
      { kind: "added", new: 15, text: "c" },
      { kind: "context", new: 16, old: 14, text: "d" },
    ]);
  });

  it("reads a one-line hunk header without counts", () => {
    expect(numberedLinesOf({ header: "@@ -1 +1 @@", lines: ["+x"] })).toEqual([
      { kind: "added", new: 1, text: "x" },
    ]);
  });
});

describe("lineCountOf", () => {
  it("counts the lines of every hunk", () => {
    expect(
      lineCountOf({
        hunks: [
          { header: "@@ -1 +1 @@", lines: ["-a", "+b"] },
          { header: "@@ -9 +9 @@", lines: [" c"] },
        ],
        path: "a.ts",
        status: "modified",
      }),
    ).toBe(3);
  });
});

describe("tokensOf", () => {
  it("splits comments, strings, numbers and keywords, and keeps the rest plain", () => {
    expect(tokensOf('const n = 42; // "quoted" in a comment')).toEqual([
      { kind: "keyword", text: "const" },
      { kind: "plain", text: " n = " },
      { kind: "number", text: "42" },
      { kind: "plain", text: "; " },
      { kind: "comment", text: '// "quoted" in a comment' },
    ]);
    expect(tokensOf("print('hi') # done")).toEqual([
      { kind: "plain", text: "print(" },
      { kind: "string", text: "'hi'" },
      { kind: "plain", text: ") " },
      { kind: "comment", text: "# done" },
    ]);
  });

  it("keeps every character and leaves a very long line plain", () => {
    const line = 'if (x) return "a\\"b";';
    expect(
      tokensOf(line)
        .map(({ text }) => text)
        .join(""),
    ).toBe(line);
    const long = "x".repeat(2001);
    expect(tokensOf(long)).toEqual([{ kind: "plain", text: long }]);
  });
});

/** A changed file whose first hunk carries `header`, or none. */
const fileWith = (header?: string) => ({
  hunks: header === undefined ? [] : [{ header, lines: [] }],
  path: "src/a.ts",
  status: "modified" as const,
});

describe("where a file's change starts", () => {
  it("reads the new file's first line from the first hunk", () => {
    expect(firstLineOf(fileWith("@@ -10,4 +12,6 @@ export const a"))).toBe(12);
    expect(firstLineOf(fileWith("@@ -1 +1 @@"))).toBe(1);
  });
  it("names none for a file with no hunk or an added empty one", () => {
    expect(firstLineOf(fileWith())).toBeUndefined();
    expect(firstLineOf(fileWith("@@ -0,0 +0,0 @@"))).toBeUndefined();
  });
});
