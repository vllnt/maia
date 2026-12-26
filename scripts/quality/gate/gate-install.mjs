import { lstatSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";

import { firstWritablePath } from "../../lib/write-access.mjs";

/**
 * The Node build refuses a managed Pi worker package that group or others
 * can write, after minutes of building. A checkout or install made under
 * umask 0002 leaves thousands of such paths, so a full gate that plans a
 * build looks for the first one before it waits for the host lock. A root
 * reached through a linked parent is not the checkout's to fix and is
 * skipped, as is Windows, which has no such mode bits.
 */
const installPaths = ["packages/agent", "node_modules"];

/** Whether every component of `path` below `root` is there and not a link. @param {string} root @param {string} path */
const linkFree = (root, path) =>
  path
    .split("/")
    .map((_, index, parts) => join(root, ...parts.slice(0, index + 1)))
    .every((component) => {
      const stats = lstatSync(component, { throwIfNoEntry: false });
      return stats !== undefined && !stats.isSymbolicLink();
    });

/** The install roots the check reads and the fix names: there, and no link on the way. @param {string} root */
const checkedRoots = (root) =>
  installPaths.filter((path) => linkFree(root, path));

/** @param {string} root @param {NodeJS.Platform} [platform] @returns {string | undefined} */
export const findWritableInstallPath = (root, platform = process.platform) => {
  if (platform === "win32") return;
  const found = firstWritablePath(
    checkedRoots(root).map((path) => join(root, path)),
  );
  return found === undefined ? undefined : relative(root, found);
};

/** Throws, naming the path and a fix that reaches no link, when the install is writable by group or others. @param {string} root @param {NodeJS.Platform} [platform] */
export const assertPrivateInstall = (root, platform = process.platform) => {
  const path = findWritableInstallPath(root, platform);
  if (path === undefined) return;
  throw new Error(
    `${path} is writable by group or others, and the Node build refuses such an install after minutes of work. In the checkout, run chmod -R go-w ${checkedRoots(root).join(" ")}, and install under umask 022.`,
  );
};
