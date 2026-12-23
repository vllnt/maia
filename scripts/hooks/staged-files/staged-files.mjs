import { isAbsolute, normalize, sep } from "node:path";

import { runChecked, runCommand } from "../../lib/process.mjs";

const defaultMaximumBytes = 2 * 1024 * 1024;
const defaultMaximumFiles = 200;
const defaultMaximumTotalBytes = 10 * 1024 * 1024;

/**
 * @typedef {Readonly<{
 *   content: string;
 *   path: string;
 * }>} StagedEntry
 */

/**
 * @typedef {Readonly<{
 *   include?: (path: string) => boolean;
 *   maximumBytes?: number;
 *   maximumBytesForPath?: (path: string) => number;
 *   maximumFiles?: number;
 *   maximumTotalBytes?: number;
 * }>} StagedOptions
 */

/** @param {string} path */
const validatePath = (path) => {
  const segments = normalize(path).split(sep);
  if (path.length === 0 || isAbsolute(path) || segments.includes("..")) {
    throw new Error(`Unsafe staged path: ${JSON.stringify(path)}`);
  }
  return path;
};

/** @param {Readonly<{ path: string; root: string }>} options */
const indexSize = ({ path, root }) => {
  const output = runChecked({
    arguments: ["cat-file", "-s", `:${path}`],
    command: "git",
    cwd: root,
  });
  const size = Number(output.trim());
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error(`Invalid staged size for ${path}.`);
  }
  return size;
};

/** @param {Readonly<{ path: string; root: string }>} options @returns {StagedEntry} */
const readIndexEntry = ({ path, root }) => ({
  content: runChecked({
    arguments: ["show", `:${path}`],
    command: "git",
    cwd: root,
  }),
  path,
});

/** @param {string} root @param {ReadonlyArray<string>} against */
const changedInIndex = (root, against) =>
  runChecked({
    arguments: [
      "diff",
      "--cached",
      "--diff-filter=ACMR",
      "--name-only",
      "-z",
      ...against,
    ],
    command: "git",
    cwd: root,
    maximumBufferBytes: 16 * 1024 * 1024,
  })
    .split("\0")
    .filter((path) => path.length > 0);

/**
 * Added, copied, modified and renamed paths in the index. While a merge
 * concludes, the paths that differ from both parents: the rest is what
 * the merged branch already brought in.
 * @param {string} root
 */
export const stagedPaths = (root) => {
  const staged = changedInIndex(root, []);
  const merging =
    runCommand({
      arguments: ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"],
      command: "git",
      cwd: root,
    }).status === 0;
  if (!merging) return staged.map(validatePath);
  const resolved = new Set(changedInIndex(root, ["MERGE_HEAD"]));
  return staged.filter((path) => resolved.has(path)).map(validatePath);
};

/** @param {ReadonlyArray<Readonly<{ path: string; size: number }>>} files */
const totalSize = (files) => files.reduce((total, { size }) => total + size, 0);

/** @param {string} root @param {StagedOptions} [options] */
export const readStagedFiles = (
  root,
  {
    include = () => true,
    maximumBytes = defaultMaximumBytes,
    maximumBytesForPath = () => maximumBytes,
    maximumFiles = defaultMaximumFiles,
    maximumTotalBytes = defaultMaximumTotalBytes,
  } = {},
) => {
  const paths = stagedPaths(root).filter(include);
  if (paths.length > maximumFiles) {
    throw new Error(
      `Too many relevant staged files (${String(paths.length)}).`,
    );
  }
  const files = paths.map((path) => ({
    path,
    size: indexSize({ path, root }),
  }));
  const oversized = files.find(
    ({ path, size }) => size > maximumBytesForPath(path),
  );
  if (oversized)
    throw new Error(`Staged file is too large: ${oversized.path}.`);
  if (totalSize(files) > maximumTotalBytes) {
    throw new Error("Relevant staged content exceeds the 10 MiB safety limit.");
  }
  return files.map(({ path }) => readIndexEntry({ path, root }));
};
