import { existsSync, readdirSync, rmdirSync } from "node:fs";
import { join, sep } from "node:path";

/** The suffix of a catalog lock file. */
export const lockSuffix = ".lock.json";
/** The most lock files one shard folder holds. */
export const shardCapacity = 10;

/** Code-unit order, which no locale changes. @param {string} left @param {string} right */
export const inOrder = (left, right) =>
  Number(left > right) - Number(left < right);

/**
 * Where each domain's lock file goes: the sorted domains fill `shard-01`,
 * `shard-02` and so on, `shardCapacity` to a folder, so the same registry
 * always gets the same paths.
 * @param {ReadonlyArray<string>} domains @returns {(domain: string) => string}
 */
export const placementOf = (domains) => {
  const sorted = domains.toSorted(inOrder);
  return (domain) => {
    const shard = Math.floor(sorted.indexOf(domain) / shardCapacity) + 1;
    return `shard-${String(shard).padStart(2, "0")}/${domain}${lockSuffix}`;
  };
};

/**
 * Every lock file under the directory, in any folder, as a `/` path, so a
 * file the manifest does not vouch for fails wherever it sits.
 * @param {string} directory @returns {ReadonlyArray<string>}
 */
export const lockNamesOf = (directory) =>
  existsSync(directory)
    ? readdirSync(directory, { encoding: "utf8", recursive: true })
        .map((name) => name.split(sep).join("/"))
        .filter((name) => name.endsWith(lockSuffix))
        .toSorted(inOrder)
    : [];

/**
 * Removes each empty folder directly under the directory, such as a shard
 * folder whose lock files all moved.
 * @param {string} directory
 */
export const pruneEmptyFolders = (directory) => {
  readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(directory, entry.name))
    .filter((folder) => readdirSync(folder).length === 0)
    .forEach((folder) => {
      rmdirSync(folder);
    });
};
