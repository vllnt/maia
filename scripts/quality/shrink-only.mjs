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
 * A covered baseline. `reseed` names a tool's pinned version and the
 * sections that tool measures: when the pin differs from the merge base's,
 * an upgrade re-seeded those sections and the check skips them. The pin
 * lives outside the baseline, so an edit to the baseline alone never
 * skips anything.
 * @typedef {Readonly<{ dependency: string; pin: string; sections: ReadonlyArray<string> }>} Reseed
 * @typedef {Readonly<{ path: string; reseed?: Reseed }>} Baseline
 */

/** @type {ReadonlyArray<Baseline>} */
export const baselines = [
  { path: "scripts/quality/lint-policy-baseline.json" },
  { path: "scripts/quality/dependency-graph-baseline.json" },
  { path: "scripts/quality/reachable-files-baseline.json" },
  {
    path: "scripts/quality/native-gate-baselines.json",
    // `native-gate --write` re-seeds the counts after a scriptc upgrade;
    // the accepted blockers stay a reviewed list.
    reseed: {
      dependency: "scriptc",
      pin: "tools/native/package.json",
      sections: ["packages", "programs"],
    },
  },
];

/**
 * Fields that describe a file or a program rather than list what it
 * excuses: a schema version, an entry file and the tool version.
 */
const ignored = new Set(["entry", "schemaVersion", "scriptc"]);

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
 * Pure: every way a baseline grew since the base, as a message that
 * names the file, the entry and the fix.
 * @param {Baseline} baseline @param {unknown} before the base's document
 * @param {unknown} after the working tree's document
 * @returns {ReadonlyArray<string>}
 */
export const growthOf = (baseline, before, after) => {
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
 * A development dependency's version in a package manifest's text.
 * @param {string | undefined} text @param {string} dependency
 * @returns {unknown}
 */
const pinnedVersion = (text, dependency) => {
  if (text === undefined) return text;
  const { devDependencies } =
    /** @type {{ devDependencies?: Record<string, unknown> }} */ (
      JSON.parse(text)
    );
  return devDependencies?.[dependency];
};

/**
 * A document without the top-level sections an upgrade re-seeded.
 * @param {unknown} document @param {ReadonlyArray<string>} sections
 * @returns {unknown}
 */
const without = (document, sections) =>
  typeof document === "object" && document !== null && !Array.isArray(document)
    ? Object.fromEntries(
        Object.entries(document).filter(([key]) => !sections.includes(key)),
      )
    : document;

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
  /** @param {string} path the file at the merge base, or undefined */
  const atBase = (path) => {
    const shown = runGit(root, ["show", `${since}:${path}`]);
    return shown.status === 0 ? shown.stdout : undefined;
  };
  /** @param {string} path the file in the working tree, or undefined */
  const inTree = (path) =>
    existsSync(join(root, path))
      ? readFileSync(join(root, path), "utf8")
      : undefined;
  return baselines.flatMap((baseline) => {
    const before = atBase(baseline.path);
    const after = inTree(baseline.path);
    if (before === undefined || after === undefined) return [];
    const { reseed } = baseline;
    const upgraded =
      reseed !== undefined &&
      pinnedVersion(atBase(reseed.pin), reseed.dependency) !==
        pinnedVersion(inTree(reseed.pin), reseed.dependency);
    const skipped = upgraded ? reseed.sections : [];
    return growthOf(
      baseline,
      without(JSON.parse(before), skipped),
      without(JSON.parse(after), skipped),
    );
  });
};

/**
 * Runs the check the way the command does: prints each finding, or a
 * summary, and returns the exit code. A base missing from the clone fails
 * when CI requires the base, and passes with a note otherwise.
 * @param {string} root
 * @param {Readonly<{ base: string; required: boolean }>} comparison
 * @param {Pick<Console, "error" | "info">} [output]
 * @returns {number}
 */
export const runShrinkOnly = (root, { base, required }, output = console) => {
  if (runGit(root, ["cat-file", "-e", `${base}^{commit}`]).status !== 0) {
    const note = `Shrink-only baselines: the base ${base} is not in this clone, so the baselines cannot be compared with it.`;
    if (!required) {
      output.info(note);
      return 0;
    }
    output.error(`${note} Fetch it.`);
    return 1;
  }
  const findings = checkShrinkOnly(root, base);
  findings.forEach((finding) => {
    output.error(finding);
  });
  if (findings.length > 0) return 1;
  output.info(
    `Shrink-only baselines: ${String(baselines.length)} files, none grew since ${base}.`,
  );
  return 0;
};

if (isDirectRun(import.meta.url))
  process.exitCode = runShrinkOnly(repositoryRoot, comparisonBase(process.env));
