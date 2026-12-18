import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import { runGit } from "./change-scope.mjs";
import { comparisonBase } from "./known-test-failures.mjs";

/**
 * Baselines never grow (docs/contributing/development.mdx#baselines-never-grow).
 * The tree checks hold the code to each legacy baseline; this check holds
 * each baseline file to its own version at the merge base, so a change
 * cannot add a violation and raise the baseline to match. Every entry
 * counts: a count, a list item, an object's key. An entry the base lacks,
 * or a count above the base's, fails. A file the base lacks is new and
 * passes. The known test failures and the instruction budgets have their
 * own base checks and are not listed here.
 */

/**
 * A covered baseline. `upgrade` names the field that records which tool
 * version measured a file's counts: when its values change, an upgrade
 * re-seeded the counts and the check skips the file.
 * @typedef {Readonly<{ path: string; upgrade?: string }>} Baseline
 */

/** @type {ReadonlyArray<Baseline>} */
export const baselines = [
  { path: "scripts/quality/lint-policy-baseline.json" },
  { path: "scripts/quality/dependency-graph-baseline.json" },
  { path: "scripts/quality/reachable-files-baseline.json" },
  { path: "scripts/quality/native-gate-baselines.json", upgrade: "scriptc" },
];

/** Fields that describe a file rather than list what it excuses. */
const ignored = new Set(["schemaVersion"]);

/** @param {string} place @param {string} part */
const under = (place, part) => (place === "" ? part : `${place} › ${part}`);

/**
 * Every entry of a baseline document and its count. A number counts as
 * itself; a string counts once, under its place in a list or, as an
 * object's value (a reason), as that object's key. A list item has no
 * index, so a reordered or split list keeps its entries.
 * @param {unknown} value @param {string} [place]
 * @returns {ReadonlyArray<readonly [string, number]>}
 */
const flatten = (value, place = "") => {
  if (typeof value === "number") return [[place, value]];
  if (typeof value === "string") return [[under(place, value), 1]];
  if (Array.isArray(value))
    return value.flatMap((item) => flatten(item, place));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value)
    .filter(([key]) => !ignored.has(key))
    .flatMap(([key, item]) =>
      typeof item === "string"
        ? [/** @type {const} */ ([under(place, key), 1])]
        : flatten(item, under(place, key)),
    );
};

/** @param {unknown} document @returns {ReadonlyMap<string, number>} */
export const entriesOf = (document) =>
  flatten(document).reduce(
    (entries, [key, count]) =>
      entries.set(key, (entries.get(key) ?? 0) + count),
    /** @type {Map<string, number>} */ (new Map()),
  );

/**
 * The values of every field named `name`, in order.
 * @param {unknown} value @param {string} name @returns {ReadonlyArray<string>}
 */
const fieldValues = (value, name) => {
  if (Array.isArray(value))
    return value.flatMap((item) => fieldValues(item, name));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === name && typeof item === "string" ? [item] : fieldValues(item, name),
  );
};

/**
 * Pure: every way a baseline grew since the base, as a message that
 * names the file, the entry and the fix.
 * @param {Baseline} baseline @param {unknown} before the base's document
 * @param {unknown} after the working tree's document
 * @returns {ReadonlyArray<string>}
 */
export const growthOf = (baseline, before, after) => {
  if (
    baseline.upgrade !== undefined &&
    fieldValues(before, baseline.upgrade).join("\n") !==
      fieldValues(after, baseline.upgrade).join("\n")
  )
    return [];
  const old = entriesOf(before);
  const fix =
    "fix the code instead; a baseline never grows (docs/contributing/development.mdx#baselines-never-grow)";
  return [...entriesOf(after)].flatMap(([entry, count]) => {
    const allowed = old.get(entry) ?? 0;
    if (count <= allowed) return [];
    return [
      allowed === 0
        ? `${baseline.path}: "${entry}" is new since the base; ${fix}`
        : `${baseline.path}: "${entry}" grew from ${String(allowed)} to ${String(count)}; ${fix}`,
    ];
  });
};

/**
 * Every finding for the working tree against the merge base of `base`.
 * @param {string} root @param {string} base
 * @returns {ReadonlyArray<string>}
 */
export const checkShrinkOnly = (root, base) => {
  const mergeBase = runGit(root, ["merge-base", base, "HEAD"]);
  if (mergeBase.status !== 0)
    return [`Shrink-only baselines: no merge base with ${base}; fetch it`];
  const since = mergeBase.stdout.trim();
  return baselines.flatMap((baseline) => {
    const shown = runGit(root, ["show", `${since}:${baseline.path}`]);
    const file = join(root, baseline.path);
    if (shown.status !== 0 || !existsSync(file)) return [];
    return growthOf(
      baseline,
      JSON.parse(shown.stdout),
      JSON.parse(readFileSync(file, "utf8")),
    );
  });
};

if (isDirectRun(import.meta.url)) {
  const { base, required } = comparisonBase(process.env);
  const readable =
    runGit(repositoryRoot, ["cat-file", "-e", `${base}^{commit}`]).status === 0;
  if (readable) {
    const findings = checkShrinkOnly(repositoryRoot, base);
    findings.forEach((finding) => {
      console.error(finding);
    });
    if (findings.length > 0) process.exitCode = 1;
    else
      console.info(
        `Shrink-only baselines: ${String(baselines.length)} files, none grew since ${base}.`,
      );
  } else {
    const note = `Shrink-only baselines: the base ${base} is not in this clone, so the baselines cannot be compared with it.`;
    if (required) {
      console.error(`${note} Fetch it.`);
      process.exitCode = 1;
    } else console.info(note);
  }
}
