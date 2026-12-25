import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../../lib/process.mjs";
import { baselinePath, checkFolderGrowth } from "../folder-growth.mjs";

export const code = "export const value = 1;\n";

/**
 * `count` code files in `folder`.
 * @param {string} folder @param {number} count
 * @returns {Readonly<Record<string, string>>}
 */
export const filesIn = (folder, count) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `${folder}/file${String(index)}.ts`,
      code,
    ]),
  );

/**
 * A file of `count` lines.
 * @param {number} count
 */
export const lines = (count) => "const line = 1;\n".repeat(count);

/**
 * The baseline file listing `folders` with their counts.
 * @param {Readonly<Record<string, number>>} folders
 */
export const baselineOf = (folders) => ({
  [baselinePath]: `${JSON.stringify({ folders, schemaVersion: 1 })}\n`,
});

/**
 * Writes every file of `files` with `write`.
 * @param {(path: string, content: string) => void} write
 * @param {Readonly<Record<string, string>>} files
 */
export const writeAll = (write, files) => {
  Object.entries(files).forEach(([path, content]) => {
    write(path, content);
  });
};

/**
 * Removes tracked files.
 * @param {string} root @param {ReadonlyArray<string>} paths
 */
export const removeFiles = (root, paths) => {
  runIsolatedGit({ arguments: ["rm", "--quiet", ...paths], cwd: root });
};

/**
 * The baseline file's document in the working tree.
 * @param {string} root
 * @returns {unknown}
 */
export const baselineIn = (root) =>
  JSON.parse(readFileSync(join(root, baselinePath), "utf8"));

/**
 * Starts the branch `name` at `from` and switches to it.
 * @param {string} root @param {string} name @param {string} from
 */
export const branchFrom = (root, name, from) => {
  runIsolatedGit({
    arguments: ["switch", "--quiet", "--create", name, from],
    cwd: root,
  });
};

/**
 * Merges the branch `name` into the current one.
 * @param {string} root @param {string} name
 */
export const mergeBranch = (root, name) => {
  runIsolatedGit({
    arguments: ["merge", "--quiet", "--no-edit", name],
    cwd: root,
  });
};

/** @param {string} root */
export const commit = (root) => {
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "work"],
    cwd: root,
  });
};

/**
 * Runs `check` in a repository whose `base` branch holds the `before` files;
 * `write` writes one file, and `commit` records the change.
 * @param {(root: string, write: (path: string, content: string) => void) => void} check
 * @param {Readonly<Record<string, string>>} [before]
 */
export const inRepository = (check, before = {}) => {
  const root = mkdtempSync(join(tmpdir(), "maia-folder-growth-"));
  /** @param {string} path @param {string} content */
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  try {
    initializeFixtureRepository(root);
    writeAll(write, { "README.md": "fixture\n", ...before });
    commit(root);
    runIsolatedGit({ arguments: ["branch", "base"], cwd: root });
    check(root, write);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/**
 * The findings of a change, committed on top of the `before` files.
 * @param {(root: string, write: (path: string, content: string) => void) => void} change
 * @param {Readonly<Record<string, string>>} [before]
 * @returns {ReadonlyArray<string>}
 */
export const findingsAfter = (change, before = {}) => {
  /** @type {ReadonlyArray<string>} */
  let findings = [];
  inRepository((root, write) => {
    change(root, write);
    commit(root);
    findings = checkFolderGrowth(root, "base");
  }, before);
  return findings;
};
