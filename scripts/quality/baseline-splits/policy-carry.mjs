import { Buffer } from "node:buffer";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { runGit } from "../change-scope.mjs";

import { carriedAcrossSplits, splitsSince } from "./baseline-splits.mjs";

/**
 * The allow-list of boundary adapters that the Effect lint rules read. A
 * split may move one of its file paths to a file the change adds, and that
 * is all it may change in it.
 */
export const policyPath = "scripts/eslint/effect-boundaries/policy/policy.mjs";

const SEPARATOR = " › ";

/**
 * One adapter of the policy, as `policy.mjs` lists it.
 * @typedef {Readonly<{ adapter: string; allows: ReadonlyArray<string>; files: ReadonlyArray<string>; reason: string }>} BoundaryAdapter
 */

const fix =
  "a split may move a path to a file it adds, from a file it makes smaller, " +
  "with the adapter's name, capabilities and reason unchanged; a new rule or " +
  "a wider list never lands this way " +
  "(docs/contributing/development.mdx#baselines-never-grow)";

/**
 * The allow-list as entries, one per adapter and file: the adapter's name,
 * its capabilities in order and its reason, then the file, so an entry
 * changes whenever its adapter's body does. `baseline-splits.mjs` reads the
 * file of an entry as a baseline entry's path and the rest as its rule.
 * @param {ReadonlyArray<BoundaryAdapter>} adapters
 * @returns {ReadonlyMap<string, number>}
 */
export const adapterEntries = (adapters) =>
  adapters
    .flatMap(({ adapter, allows, files, reason }) =>
      files.map((file) =>
        [
          adapter,
          [...new Set(allows)].toSorted().join(", "),
          reason,
          file,
        ].join(SEPARATOR),
      ),
    )
    .reduce(
      (entries, entry) => entries.set(entry, (entries.get(entry) ?? 0) + 1),
      /** @type {Map<string, number>} */ (new Map()),
    );

/**
 * What a policy's entries may hold after a change: the base's own, and a
 * file the change adds in place of a file it made smaller, under the same
 * adapter body. Any other entry the tree lists is a finding.
 * @param {ReadonlyArray<BoundaryAdapter>} before the base's adapters
 * @param {ReadonlyArray<BoundaryAdapter>} after the tree's adapters
 * @param {import("./baseline-splits.mjs").Splits} splits
 * @returns {ReadonlyArray<string>}
 */
export const policyFindings = (before, after, splits) => {
  const allowed = carriedAcrossSplits(
    adapterEntries(before),
    adapterEntries(after),
    splits,
  );
  return [...adapterEntries(after)]
    .filter(([entry, count]) => count > (allowed.get(entry) ?? 0))
    .map(([entry, count]) => {
      const [adapter] = entry.split(SEPARATOR);
      const file = entry.slice(entry.lastIndexOf(SEPARATOR) + SEPARATOR.length);
      const known = allowed.get(entry) ?? 0;
      const what =
        known === 0
          ? `an entry the base lacks`
          : `${String(count)} times, up from ${String(known)}`;
      return `${policyPath}: adapter "${adapter ?? ""}" lists ${file}, ${what}; ${fix}`;
    });
};

/** @param {unknown} value @returns {value is ReadonlyArray<string>} */
const isTexts = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** @param {unknown} value @returns {value is BoundaryAdapter} */
const isAdapter = (value) =>
  typeof value === "object" &&
  value !== null &&
  "adapter" in value &&
  typeof value.adapter === "string" &&
  "reason" in value &&
  typeof value.reason === "string" &&
  "allows" in value &&
  isTexts(value.allows) &&
  "files" in value &&
  isTexts(value.files);

/**
 * The adapters of a policy module's text. The module is self-contained data,
 * so it loads from a `data:` URL, which is how the base's copy loads
 * without a file on disk.
 * @param {string} text
 * @returns {Promise<ReadonlyArray<BoundaryAdapter>>}
 */
export const adaptersOf = async (text) => {
  /** @type {{ effectBoundariesPolicy?: { boundaryAdapters?: unknown } }} */
  const loaded = await import(
    `data:text/javascript;base64,${Buffer.from(text).toString("base64")}`
  );
  const adapters = loaded.effectBoundariesPolicy?.boundaryAdapters;
  if (!Array.isArray(adapters) || !adapters.every(isAdapter))
    throw new TypeError("it exports no list of boundary adapters");
  return adapters;
};

/** @param {string} side @param {unknown} error */
const unreadable = (side, error) =>
  `${policyPath}: the ${side}'s policy cannot be read (${error instanceof Error ? error.message : String(error)}), so it cannot be compared with the base's`;

/**
 * Every finding for the policy in the working tree at `root` against its
 * version at the merge base of `base`. A policy that either side lacks, or
 * that the change leaves unchanged, gives none; an unreadable one fails
 * closed. The function reads the repository before its first `await`, so a
 * caller may drop the repository once it holds the promise.
 * @param {string} root @param {string} base
 * @returns {Promise<ReadonlyArray<string>>}
 */
export const checkPolicyCarry = async (root, base) => {
  const mergeBase = runGit(root, ["merge-base", base, "HEAD"]);
  if (mergeBase.status !== 0) return [];
  const since = mergeBase.stdout.trim();
  const shown = runGit(root, ["show", `${since}:${policyPath}`]);
  if (shown.status !== 0 || !existsSync(join(root, policyPath))) return [];
  const after = readFileSync(join(root, policyPath), "utf8");
  if (shown.stdout === after) return [];
  const splits = splitsSince(root, since);
  const [old, now] = await Promise.allSettled([
    adaptersOf(shown.stdout),
    adaptersOf(after),
  ]);
  if (old.status === "rejected") return [unreadable("base", old.reason)];
  if (now.status === "rejected") return [unreadable("tree", now.reason)];
  return policyFindings(old.value, now.value, splits);
};
