import { chmodSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Group and world write access in a checkout. The Node build refuses a
 * managed Pi worker package that group or others can write, and Git and an
 * install create files under the caller's umask, where 0002 gives 0664. Both
 * walks skip every symbolic link with its target: a link's own mode means
 * nothing, and its target may belong to every dev worktree, as the Turborepo
 * cache behind `.cache/turbo` does.
 */

/** @param {import("node:fs").Stats} stats */
const groupOrOthersWrite = (stats) => (stats.mode & 0o022) !== 0;

/** @param {string} path @returns {string | undefined} */
const writableAtOrBelow = (path) => {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats === undefined || stats.isSymbolicLink()) return;
  if (groupOrOthersWrite(stats)) return path;
  return stats.isDirectory()
    ? firstWritablePath(readdirSync(path).map((name) => join(path, name)))
    : undefined;
};

/**
 * The first path, at or under each of `paths` in turn, that group or others
 * can write. The walk stops at it.
 * @param {ReadonlyArray<string>} paths @returns {string | undefined}
 */
export const firstWritablePath = (paths) => {
  /** @type {Array<string>} */
  const found = [];
  paths.some((path) => {
    const hit = writableAtOrBelow(path);
    if (hit !== undefined) found.push(hit);
    return hit !== undefined;
  });
  return found[0];
};

/**
 * Removes the group and world write bits from every file and directory at or
 * under `path`. The install copies a file from the shared pnpm store with the
 * store's mode, which holds those bits once an install ran under umask 0002;
 * `packageImportMethod: clone-or-copy` (pnpm-workspace.yaml) never hard-links
 * a file to the store, so this changes nothing outside the checkout.
 * @param {string} path
 * @returns {void}
 */
export const restrictWriteAccess = (path) => {
  const stats = lstatSync(path);
  if (groupOrOthersWrite(stats)) chmodSync(path, stats.mode & 0o7755);
  if (!stats.isDirectory()) return;
  readdirSync(path, { withFileTypes: true })
    .filter((entry) => !entry.isSymbolicLink())
    .forEach((entry) => {
      restrictWriteAccess(join(path, entry.name));
    });
};
