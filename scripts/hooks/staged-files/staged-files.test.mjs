import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import { readStagedFiles } from "./staged-files.mjs";

const createRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-staged-files-"));
  initializeFixtureRepository(root);
  return root;
};

void test("reads index content instead of an unstaged working copy", (context) => {
  const root = createRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const path = join(root, "example.ts");
  writeFileSync(path, "export const value = 'staged';\n");
  runIsolatedGit({ arguments: ["add", "example.ts"], cwd: root });
  writeFileSync(path, "export const value = 'unstaged';\n");

  assert.deepEqual(readStagedFiles(root), [
    { content: "export const value = 'staged';\n", path: "example.ts" },
  ]);
});

void test("bounds staged file size before reading content", (context) => {
  const root = createRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  writeFileSync(join(root, "large.ts"), "12345");
  runIsolatedGit({ arguments: ["add", "large.ts"], cwd: root });

  assert.throws(
    () => readStagedFiles(root, { maximumBytes: 4 }),
    /Staged file is too large/u,
  );
  assert.throws(
    () =>
      readStagedFiles(root, {
        maximumBytesForPath: (path) => (path === "large.ts" ? 4 : 10),
      }),
    /Staged file is too large/u,
  );
});
