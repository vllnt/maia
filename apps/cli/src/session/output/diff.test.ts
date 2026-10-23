import assert from "node:assert/strict";
import test from "node:test";

import {
  FORGED,
  INVISIBLE,
  leaksForged,
} from "../../testing/fixtures/index.js";

import { formatSessionDiff } from "./diff.js";

const result = {
  baseRevision: "a".repeat(40),
  branch: "maia/workspace_coder",
  deletions: 1,
  files: [
    { deletions: 1, insertions: 3, path: "src/app.ts", status: "modified" },
    { path: "logo.png", status: "added" },
    {
      deletions: 0,
      insertions: 0,
      path: "new.md",
      previousPath: "old.md",
      status: "renamed",
    },
  ],
  insertions: 3,
  method: "session.diff",
  sessionId: "session_coder",
  totalFiles: 4,
} as const;

void test("lists each changed file with its counts and the total", () => {
  assert.equal(
    formatSessionDiff(result),
    [
      "modified\t+3\t-1\tsrc/app.ts",
      "added\tbinary\tlogo.png",
      "renamed\t+0\t-0\told.md -> new.md",
      "total\t+3\t-1\t4 files (1 not listed)",
      "",
    ].join("\n"),
  );
});

void test("prints the patch without terminal control sequences and marks a cut", () => {
  const output = formatSessionDiff({
    ...result,
    patch: "+\u001B]0;owned\u0007line\n",
    patchTruncated: true,
  });
  assert.equal(output.includes("\u001B"), false);
  assert.equal(output.includes("\u0007"), false);
  assert.match(output, /\+�\]0;owned�line\n\[patch truncated\]\n$/u);
});

void test("a path cannot start a line, and a patch loses invisible controls but keeps its lines", () => {
  const forgedPath = formatSessionDiff({
    ...result,
    files: [{ deletions: 0, insertions: 1, path: FORGED, status: "modified" }],
  });
  assert.equal(leaksForged(forgedPath), false);
  assert.equal(
    formatSessionDiff({
      ...result,
      files: [],
      patch: `+a${INVISIBLE}b\n+c\td\n`,
    }).endsWith("\n+a����b\n+c\td\n"),
    true,
  );
});
