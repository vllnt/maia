import { lstatSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";

/**
 * The Node build refuses a managed Pi worker package that group or others
 * can write, after minutes of building. A checkout or install made under
 * umask 0002 leaves thousands of such paths, so the full gate looks for the
 * first one before it waits for the host lock. The walk skips links, whose
 * own mode means nothing, and Windows, which has no such mode bits.
 */
const installPaths = ["packages/agent", "node_modules"];

/**
 * The first path at or under `path` that group or others can write. The
 * search stops at the first hit and descends into it once more for its path,
 * so a directory of thousands of entries never deepens the stack.
 * @param {string} path @returns {string | undefined}
 */
const firstWritable = (path) => {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats === undefined || stats.isSymbolicLink()) return;
  if ((stats.mode & 0o022) !== 0) return path;
  if (!stats.isDirectory()) return;
  const hit = readdirSync(path)
    .map((name) => join(path, name))
    .find((child) => firstWritable(child) !== undefined);
  return hit === undefined ? undefined : firstWritable(hit);
};

/** @param {string} root @param {NodeJS.Platform} [platform] @returns {string | undefined} */
export const findWritableInstallPath = (root, platform = process.platform) => {
  if (platform === "win32") return;
  const found = installPaths
    .map((path) => firstWritable(join(root, path)))
    .find((path) => path !== undefined);
  return found === undefined ? undefined : relative(root, found);
};

/** Throws, naming the path and the fix, when the install is writable by group or others. @param {string} root @param {NodeJS.Platform} [platform] */
export const assertPrivateInstall = (root, platform = process.platform) => {
  const path = findWritableInstallPath(root, platform);
  if (path === undefined) return;
  throw new Error(
    `${path} is writable by group or others, and the Node build refuses such an install after minutes of work. In the checkout, run chmod -R go-w ${installPaths.join(" ")}, and install under umask 022.`,
  );
};
