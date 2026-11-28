import { describe, expect, it } from "vitest";

import {
  changesOf,
  hunksByPath,
  type SessionDiff,
  unquotedPath,
} from "./patch";

const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,3 +1,3 @@ export const main",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  " const c = 4;",
  "@@ -10,2 +10,3 @@",
  " // tail",
  "+--- not a header inside a hunk",
  "\\ No newline at end of file",
  "diff --git a/old name.md b/docs/new.md",
  "similarity index 90%",
  "rename from old name.md",
  "rename to docs/new.md",
  "--- a/old name.md",
  "+++ b/docs/new.md",
  "@@ -1 +1 @@",
  "-old",
  "+new",
  "diff --git a/gone.txt b/gone.txt",
  "deleted file mode 100644",
  "--- a/gone.txt",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-bye",
  "diff --git a/logo.png b/logo.png",
  "Binary files a/logo.png and b/logo.png differ",
  "",
].join("\n");

const DIFF: SessionDiff = {
  baseRevision: "a".repeat(40),
  branch: "maia/fix-login",
  deletions: 3,
  files: [
    { deletions: 1, insertions: 2, path: "src/app.ts", status: "modified" },
    {
      deletions: 1,
      insertions: 1,
      path: "docs/new.md",
      previousPath: "old name.md",
      status: "renamed",
    },
    { deletions: 1, insertions: 0, path: "gone.txt", status: "deleted" },
    { path: "logo.png", status: "modified" },
  ],
  insertions: 3,
  method: "session.diff",
  patch: PATCH,
  sessionId: "session_one",
  totalFiles: 4,
};

describe("hunksByPath", () => {
  it("splits each file's hunks and keeps only hunk lines", () => {
    const hunks = hunksByPath(PATCH);
    expect(hunks.get("src/app.ts")).toEqual([
      {
        header: "@@ -1,3 +1,3 @@ export const main",
        lines: [
          " const a = 1;",
          "-const b = 2;",
          "+const b = 3;",
          " const c = 4;",
        ],
      },
      {
        header: "@@ -10,2 +10,3 @@",
        lines: [" // tail", "+--- not a header inside a hunk"],
      },
    ]);
  });

  it("keys a rename by its new path and a deletion by its old one", () => {
    const hunks = hunksByPath(PATCH);
    expect(hunks.get("docs/new.md")?.[0]?.lines).toEqual(["-old", "+new"]);
    expect(hunks.get("gone.txt")?.[0]?.lines).toEqual(["-bye"]);
  });

  it("lists a binary file with no hunks", () => {
    expect(hunksByPath(PATCH).get("logo.png")).toEqual([]);
  });

  it("reads nothing from an empty patch", () => {
    expect(hunksByPath("").size).toBe(0);
  });
});

describe("unquotedPath", () => {
  it("reads Git's quoted paths with escapes and octal UTF-8 bytes", () => {
    expect(unquotedPath('"b/caf\\303\\251.md"')).toBe("b/café.md");
    expect(unquotedPath('"a/say \\"hi\\".txt"')).toBe('a/say "hi".txt');
    expect(unquotedPath("b/plain.ts")).toBe("b/plain.ts");
  });
});

describe("changesOf", () => {
  it("maps every listed file with its hunks, counts and base", () => {
    const view = changesOf(DIFF, "main");
    expect(view.base).toBe("main");
    expect(view.branch).toBe("maia/fix-login");
    expect(view.files.map(({ path, status }) => [path, status])).toEqual([
      ["src/app.ts", "modified"],
      ["docs/new.md", "renamed"],
      ["gone.txt", "deleted"],
      ["logo.png", "modified"],
    ]);
    expect(view.files[1]?.previousPath).toBe("old name.md");
    expect(view.files[3]?.insertions).toBeUndefined();
    expect(view.files.some(({ cut }) => cut === true)).toBe(false);
    expect(view.unlisted).toBeUndefined();
  });

  it("counts the files the Node changed past the ones it lists", () => {
    expect(changesOf({ ...DIFF, totalFiles: 300 }).unlisted).toBe(296);
  });

  it("marks the last file the cut patch reached and the text files after it", () => {
    const cutPatch = PATCH.slice(0, PATCH.indexOf("diff --git a/gone.txt"));
    const view = changesOf({ ...DIFF, patch: cutPatch, patchTruncated: true });
    expect(view.files.map(({ cut }) => cut ?? false)).toEqual([
      false,
      true,
      true,
      // A binary file never has hunks, cut or not.
      false,
    ]);
    expect(view.files[2]?.hunks).toEqual([]);
  });

  it("reads a stat answer (no patch) as files without hunks", () => {
    const { patch: _patch, ...stat } = DIFF;
    const view = changesOf(stat);
    expect(view.files.every(({ hunks }) => hunks.length === 0)).toBe(true);
  });
});
