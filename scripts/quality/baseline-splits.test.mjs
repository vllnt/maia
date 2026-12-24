import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import { carriedAcrossSplits, splitsSince } from "./baseline-splits.mjs";
import { checkShrinkOnly } from "./shrink-only.mjs";

const fix =
  "fix the code instead; a baseline never grows (docs/contributing/development.mdx#baselines-never-grow)";
const lintPath = "scripts/quality/lint-policy-baseline.json";
const escapesPath = "scripts/quality/type-escapes-baseline.json";

const original = "pkg/src/original.ts";
const part = "pkg/src/original-part.ts";
const sibling = "pkg/src/sibling.ts";
const abroad = "other/src/original-part.ts";

/**
 * A source file of `count` lines, each named after `name`.
 * @param {number} count @param {string} [name]
 */
const lines = (count, name = "line") =>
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
const documents = ({ casts, rules }) => ({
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
const kept = (counts) => ({ "maia-effect/kept": counts });

const base = {
  [original]: lines(20),
  "other/package.json": { name: "other" },
  "pkg/package.json": { name: "pkg" },
  [sibling]: lines(5, "sibling"),
  ...documents({ casts: { [original]: 2 }, rules: kept({ [original]: 3 }) }),
};

/** @param {string} root */
const commit = (root) => {
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "work"],
    cwd: root,
  });
};

/**
 * Runs `check` in a repository whose `base` branch holds the base files;
 * `write` changes one file and `commit` records the change.
 * @param {(root: string, write: (path: string, content: unknown) => void) => void} check
 */
const inRepository = (check) => {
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
    Object.entries(base).forEach(([path, content]) => {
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
 * then commits it.
 * @param {Readonly<Record<string, unknown>>} files
 * @returns {ReadonlyArray<string>}
 */
const findingsAfter = (files) => {
  /** @type {ReadonlyArray<string>} */
  let findings = [];
  inRepository((root, write) => {
    Object.entries(files).forEach(([path, content]) => {
      if (content === undefined) rmSync(join(root, path));
      else write(path, content);
    });
    commit(root);
    findings = checkShrinkOnly(root, "base");
  });
  return findings;
};

/** @param {string} rule @param {string} path */
const lintEntry = (rule, path) => `effectBoundaries › ${rule} › ${path}`;

/** @param {string} path @param {string} [rule] */
const isNew = (path, rule = "maia-effect/kept") => [
  `${lintPath}: "${lintEntry(rule, path)}" is new since the base; ${fix}`,
  `${escapesPath}: "files › ${path} › as unknown as" is new since the base; ${fix}`,
];

void test("a split hands the original's entries to its new part", () => {
  assert.deepEqual(
    findingsAfter({
      [original]: lines(10),
      [part]: lines(10, "part"),
      ...documents({
        casts: { [original]: 1, [part]: 1 },
        rules: kept({ [original]: 2, [part]: 1 }),
      }),
    }),
    [],
  );
});

void test("parts may take less than the original freed", () => {
  assert.deepEqual(
    findingsAfter({
      [original]: lines(10),
      [part]: lines(10, "part"),
      ...documents({
        casts: { [original]: 1 },
        rules: kept({ [original]: 1, [part]: 1 }),
      }),
    }),
    [],
  );
});

void test("a deleted original, one half read as a rename, hands its entries to both halves", () => {
  assert.deepEqual(
    findingsAfter({
      [original]: undefined,
      "pkg/src/head.ts": lines(14),
      "pkg/src/tail.ts": lines(6, "tail"),
      ...documents({
        casts: { "pkg/src/head.ts": 1, "pkg/src/tail.ts": 1 },
        rules: kept({ "pkg/src/head.ts": 2, "pkg/src/tail.ts": 1 }),
      }),
    }),
    [],
  );
});

void test("a deleted original that no part resembles hands its entries to its parts", () => {
  assert.deepEqual(
    findingsAfter({
      [original]: undefined,
      "pkg/src/a.ts": lines(7, "a"),
      "pkg/src/b.ts": lines(7, "b"),
      "pkg/src/c.ts": lines(6, "c"),
      ...documents({
        casts: { "pkg/src/a.ts": 1, "pkg/src/b.ts": 1 },
        rules: kept({
          "pkg/src/a.ts": 1,
          "pkg/src/b.ts": 1,
          "pkg/src/c.ts": 1,
        }),
      }),
    }),
    [],
  );
});

void test("an entry moved to a file that existed at the base fails", () => {
  assert.deepEqual(
    findingsAfter({
      [original]: lines(10),
      ...documents({
        casts: { [sibling]: 2 },
        rules: kept({ [sibling]: 3 }),
      }),
    }),
    isNew(sibling),
  );
});

void test("an entry moved to a new file of another package fails", () => {
  assert.deepEqual(
    findingsAfter({
      [abroad]: lines(10, "part"),
      [original]: lines(10),
      ...documents({
        casts: { [abroad]: 2 },
        rules: kept({ [abroad]: 3 }),
      }),
    }),
    isNew(abroad),
  );
});

void test("a part that takes more than the original freed fails", () => {
  assert.deepEqual(
    findingsAfter({
      [original]: lines(10),
      [part]: lines(10, "part"),
      ...documents({
        casts: { [original]: 1, [part]: 1 },
        rules: kept({ [original]: 2, [part]: 2 }),
      }),
    }),
    [
      `${lintPath}: "${lintEntry("maia-effect/kept", part)}" grew from 1 to 2; ${fix}`,
    ],
  );
});

void test("an original that neither shrinks nor goes hands over nothing", () => {
  assert.deepEqual(
    findingsAfter({
      [part]: lines(10, "part"),
      ...documents({
        casts: { [original]: 1, [part]: 1 },
        rules: kept({ [original]: 2, [part]: 1 }),
      }),
    }),
    isNew(part),
  );
});

void test("an original that grows hands over nothing", () => {
  assert.deepEqual(
    findingsAfter({
      [original]: lines(25),
      [part]: lines(10, "part"),
      ...documents({
        casts: { [original]: 1, [part]: 1 },
        rules: kept({ [original]: 2, [part]: 1 }),
      }),
    }),
    isNew(part),
  );
});

void test("a part cannot take a rule the original lacked", () => {
  assert.deepEqual(
    findingsAfter({
      [original]: lines(10),
      [part]: lines(10, "part"),
      ...documents({
        casts: { [original]: 1, [part]: 1 },
        rules: {
          ...kept({ [original]: 2, [part]: 1 }),
          "maia-effect/fresh": { [part]: 1 },
        },
      }),
    }),
    [
      `${lintPath}: "${lintEntry("maia-effect/fresh", part)}" is new since the base; ${fix}`,
    ],
  );
});

void test("two parts share what the original freed, in path order", () => {
  const before = new Map([[lintEntry("r", original), 3]]);
  const after = new Map([
    [lintEntry("r", "pkg/a.ts"), 1],
    [lintEntry("r", "pkg/b.ts"), 2],
    [lintEntry("r", original), 1],
  ]);
  assert.deepEqual(
    carriedAcrossSplits(before, after, {
      added: new Set(["pkg/a.ts", "pkg/b.ts"]),
      packageOf: () => "pkg",
      released: new Set([original]),
    }),
    new Map([
      [lintEntry("r", "pkg/a.ts"), 1],
      [lintEntry("r", "pkg/b.ts"), 1],
      [lintEntry("r", original), 3],
    ]),
  );
});

void test("an entry that names two new files carries nothing", () => {
  const before = new Map([[`cycles › ${original}`, 2]]);
  const after = new Map([["cycles › pkg/a.ts › static pkg/b.ts", 1]]);
  assert.deepEqual(
    carriedAcrossSplits(before, after, {
      added: new Set(["pkg/a.ts", "pkg/b.ts"]),
      packageOf: () => "pkg",
      released: new Set([original]),
    }),
    before,
  );
});

void test("git that cannot list the change finds no split", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-split-carry-"));
  try {
    assert.deepEqual(splitsSince(root, "base"), {
      added: new Set(),
      released: new Set(),
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
