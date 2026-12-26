import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../../lib/process.mjs";
import { checkShrinkOnly } from "../../shrink/shrink-only.mjs";

export const fix =
  "fix the code instead; a baseline never grows (docs/contributing/development.mdx#baselines-never-grow)";
export const lintPath = "scripts/quality/lint-policy/lint-policy-baseline.json";
const escapesPath = "scripts/quality/shrink/type-escapes-baseline.json";
export const graphPath =
  "scripts/quality/import-graph/dependency-graph-baseline.json";
export const exclusionsPath = "apps/web/config/ci-exclusions.json";

export const original = "pkg/src/original.ts";
export const part = "pkg/src/original-part.ts";
export const sibling = "pkg/src/sibling.ts";
export const abroad = "other/src/original-part.ts";
export const peer = "pkg/src/peer.ts";
export const one = "pkg/src/one.ts";
export const two = "pkg/src/two.ts";
export const oneMoved = "pkg/src/one-moved.ts";
export const twoMoved = "pkg/src/two-moved.ts";

/**
 * A source file of `count` lines, each named after `name`.
 * @param {number} count @param {string} [name]
 */
export const lines = (count, name = "line") =>
  `${Array.from(
    { length: count },
    (_, index) => `export const ${name}${String(index)} = ${String(index)};`,
  ).join("\n")}\n`;

/**
 * A count per file.
 * @typedef {Readonly<Record<string, number>>} Counts
 */

/**
 * The lint-policy and type-escapes documents: `rules` maps each rule to
 * the count it excuses per file, `casts` the escapes per file.
 * @param {Readonly<{ casts: Counts; rules: Readonly<Record<string, Counts>> }>} entries
 */
export const documents = ({ casts, rules }) => ({
  [escapesPath]: {
    files: Object.fromEntries(
      Object.entries(casts).map(([path, count]) => [
        path,
        { "as unknown as": count },
      ]),
    ),
    schemaVersion: 1,
  },
  [lintPath]: { effectBoundaries: rules, schemaVersion: 2 },
});

/** @param {Counts} counts */
export const kept = (counts) => ({ "maia-effect/kept": counts });

export const base = {
  [original]: lines(20),
  "other/package.json": { name: "other" },
  "pkg/package.json": { name: "pkg" },
  [sibling]: lines(5, "sibling"),
  ...documents({ casts: { [original]: 2 }, rules: kept({ [original]: 3 }) }),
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
 * Runs `check` in a repository whose `base` branch holds the base files and
 * `more`; `write` changes one file and `commit` records the change.
 * @param {(root: string, write: (path: string, content: unknown) => void) => void} check
 * @param {Readonly<Record<string, unknown>>} [more]
 */
export const inRepository = (check, more = {}) => {
  const root = mkdtempSync(join(tmpdir(), "maia-split-carry-"));
  /** @param {string} path @param {unknown} content */
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  };
  try {
    initializeFixtureRepository(root);
    Object.entries({ ...base, ...more }).forEach(([path, content]) => {
      write(path, content);
    });
    commit(root);
    runIsolatedGit({ arguments: ["branch", "base"], cwd: root });
    check(root, write);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/**
 * The findings of a change that writes `files` (`undefined` deletes one),
 * then commits it, on a base that also holds `before`, as of `today`.
 * @param {Readonly<Record<string, unknown>>} files
 * @param {Readonly<{ before?: Readonly<Record<string, unknown>>; today?: string }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const findingsAfter = (files, { before, today } = {}) => {
  /** @type {ReadonlyArray<string>} */
  let findings = [];
  inRepository((root, write) => {
    Object.entries(files).forEach(([path, content]) => {
      if (content === undefined) rmSync(join(root, path));
      else write(path, content);
    });
    commit(root);
    findings = checkShrinkOnly(root, "base", today);
  }, before);
  return findings;
};

/** @param {string} rule @param {string} path */
export const lintEntry = (rule, path) => `effectBoundaries › ${rule} › ${path}`;

/** @param {string} path */
export const lintNew = (path) =>
  `${lintPath}: "${lintEntry("maia-effect/kept", path)}" is new since the base; ${fix}`;

/** @param {string} path */
export const isNew = (path) => [
  lintNew(path),
  `${escapesPath}: "files › ${path} › as unknown as" is new since the base; ${fix}`,
];

/**
 * A dependency-graph document whose one cycle lists `edges`.
 * @param {Readonly<Record<string, ReadonlyArray<string>>>} edges
 */
export const cycle = (edges) => ({
  [graphPath]: { cycles: { withTypes: [edges] }, schemaVersion: 2 },
});
