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
import { runGit } from "./change-scope.mjs";
import { checkShrinkOnly } from "./shrink-only.mjs";

const fix =
  "fix the code instead; a baseline never grows (docs/contributing/development.mdx#baselines-never-grow)";
const lintPath = "scripts/quality/lint-policy-baseline.json";
const escapesPath = "scripts/quality/type-escapes-baseline.json";
const graphPath = "scripts/quality/dependency-graph-baseline.json";
const exclusionsPath = "apps/web/playwright.ci-exclusions.json";

const original = "pkg/src/original.ts";
const part = "pkg/src/original-part.ts";
const sibling = "pkg/src/sibling.ts";
const abroad = "other/src/original-part.ts";
const peer = "pkg/src/peer.ts";
const one = "pkg/src/one.ts";
const two = "pkg/src/two.ts";
const oneMoved = "pkg/src/one-moved.ts";
const twoMoved = "pkg/src/two-moved.ts";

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
 * Runs `check` in a repository whose `base` branch holds the base files and
 * `more`; `write` changes one file and `commit` records the change.
 * @param {(root: string, write: (path: string, content: unknown) => void) => void} check
 * @param {Readonly<Record<string, unknown>>} [more]
 */
const inRepository = (check, more = {}) => {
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
const findingsAfter = (files, { before, today } = {}) => {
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
const lintEntry = (rule, path) => `effectBoundaries › ${rule} › ${path}`;

/** @param {string} path */
const lintNew = (path) =>
  `${lintPath}: "${lintEntry("maia-effect/kept", path)}" is new since the base; ${fix}`;

/** @param {string} path */
const isNew = (path) => [
  lintNew(path),
  `${escapesPath}: "files › ${path} › as unknown as" is new since the base; ${fix}`,
];

/**
 * A dependency-graph document whose one cycle lists `edges`.
 * @param {Readonly<Record<string, ReadonlyArray<string>>>} edges
 */
const cycle = (edges) => ({
  [graphPath]: { cycles: { withTypes: [edges] }, schemaVersion: 2 },
});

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

void test("a deleted file and a new one that git reads as no rename carry no entries", () => {
  assert.deepEqual(
    findingsAfter({
      [original]: undefined,
      [part]: lines(10, "part"),
      ...documents({
        casts: { [part]: 1 },
        rules: kept({ [part]: 2 }),
      }),
    }),
    isNew(part),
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

void test("an existing file renamed under another name takes no entries", () => {
  const moved = "pkg/src/sibling-moved.ts";
  assert.deepEqual(
    findingsAfter({
      [moved]: lines(5, "sibling"),
      [original]: lines(10),
      [sibling]: undefined,
      ...documents({
        casts: { [moved]: 1, [original]: 1 },
        rules: kept({ [moved]: 1, [original]: 2 }),
      }),
    }),
    isNew(moved),
  );
});

void test("two renamed files that grow cannot move budget between them", () => {
  assert.deepEqual(
    findingsAfter(
      {
        [one]: undefined,
        [oneMoved]: lines(25, "one"),
        [two]: undefined,
        [twoMoved]: lines(25, "two"),
        ...documents({
          casts: { [original]: 2 },
          rules: kept({ [oneMoved]: 4, [original]: 3 }),
        }),
      },
      {
        before: {
          [one]: lines(20, "one"),
          [two]: lines(20, "two"),
          ...documents({
            casts: { [original]: 2 },
            rules: kept({ [one]: 2, [original]: 3, [two]: 2 }),
          }),
        },
      },
    ),
    [
      `${lintPath}: "${lintEntry("maia-effect/kept", oneMoved)}" grew from 2 to 4; ${fix}`,
    ],
  );
});

void test("an original renamed and grown hands nothing to a new part", () => {
  const grown = "pkg/src/original-grown.ts";
  assert.deepEqual(
    findingsAfter({
      [grown]: lines(25),
      [original]: undefined,
      [part]: lines(10, "part"),
      ...documents({
        casts: { [grown]: 1, [part]: 1 },
        rules: kept({ [grown]: 2, [part]: 1 }),
      }),
    }),
    isNew(part),
  );
});

/**
 * A file of `other` renamed into `pkg` at `size` lines, and a new `part`
 * that takes its entries.
 * @param {number} size @param {string} newPart
 */
const renamedAcross = (size, newPart) => {
  const old = "other/src/old.ts";
  return findingsAfter(
    {
      [newPart]: lines(10, "new"),
      [old]: undefined,
      "pkg/src/old.ts": lines(size, "old"),
      ...documents({
        casts: { [original]: 2 },
        rules: kept({ [newPart]: 3, [original]: 3 }),
      }),
    },
    {
      before: {
        [old]: lines(20, "old"),
        ...documents({
          casts: { [original]: 2 },
          rules: kept({ [old]: 3, [original]: 3 }),
        }),
      },
    },
  );
};

void test("a file renamed into another package, as it was, hands nothing to a new file there", () => {
  assert.deepEqual(renamedAcross(20, "pkg/src/brand-new.ts"), [
    lintNew("pkg/src/brand-new.ts"),
  ]);
});

void test("a file renamed into another package and smaller hands its entries to a new file of its old package", () => {
  assert.deepEqual(renamedAcross(14, "other/src/brand-new.ts"), []);
});

void test("a file renamed into another package and smaller hands nothing to a new file of the package it moved to", () => {
  assert.deepEqual(renamedAcross(14, "pkg/src/brand-new.ts"), [
    lintNew("pkg/src/brand-new.ts"),
  ]);
});

void test("a nested package whose package.json goes keeps its files out of the parent", () => {
  const nested = "pkg/sub/original.ts";
  assert.deepEqual(
    findingsAfter(
      {
        [nested]: lines(10, "sub"),
        [part]: lines(10, "part"),
        "pkg/sub/package.json": undefined,
        ...documents({
          casts: { [original]: 2 },
          rules: kept({ [nested]: 2, [original]: 3, [part]: 1 }),
        }),
      },
      {
        before: {
          [nested]: lines(20, "sub"),
          "pkg/sub/package.json": { name: "sub" },
          ...documents({
            casts: { [original]: 2 },
            rules: kept({ [nested]: 3, [original]: 3 }),
          }),
        },
      },
    ),
    [lintNew(part)],
  );
});

void test("a new file whose package.json goes does not join the package of a smaller file", () => {
  const smaller = "tools/original.ts";
  const newPart = "other/src/original-part.ts";
  assert.deepEqual(
    findingsAfter(
      {
        [newPart]: lines(10, "part"),
        "other/package.json": undefined,
        [smaller]: lines(10, "tools"),
        ...documents({
          casts: { [original]: 2 },
          rules: kept({ [newPart]: 1, [original]: 3, [smaller]: 2 }),
        }),
      },
      {
        before: {
          [smaller]: lines(20, "tools"),
          ...documents({
            casts: { [original]: 2 },
            rules: kept({ [original]: 3, [smaller]: 3 }),
          }),
        },
      },
    ),
    [lintNew(newPart)],
  );
});

void test("a cycle edge moves to a part with its original", () => {
  assert.deepEqual(
    findingsAfter(
      {
        [original]: lines(10),
        [part]: lines(10, "part"),
        ...cycle({ [part]: [`static ${peer}`] }),
      },
      {
        before: {
          [peer]: lines(5, "peer"),
          ...cycle({ [original]: [`static ${peer}`] }),
        },
      },
    ),
    [],
  );
});

void test("a cycle edge that changes kind frees nothing for a part", () => {
  assert.deepEqual(
    findingsAfter(
      {
        [original]: lines(19),
        [part]: lines(5, "part"),
        ...cycle({ [original]: [`type ${peer}`], [part]: [`static ${peer}`] }),
      },
      {
        before: {
          [peer]: lines(5, "peer"),
          ...cycle({ [original]: [`static ${peer}`] }),
        },
      },
    ),
    [
      `${graphPath}: "cycles › withTypes › ${part} › static ${peer}" is new since the base; ${fix}`,
    ],
  );
});

void test("a cycle edge to a smaller file that changes kind frees nothing for a new target", () => {
  const added = "pkg/src/peer-part.ts";
  assert.deepEqual(
    findingsAfter(
      {
        [added]: lines(5, "added"),
        [peer]: lines(19, "peer"),
        ...cycle({ [original]: [`type ${peer}`, `static ${added}`] }),
      },
      {
        before: {
          [peer]: lines(20, "peer"),
          ...cycle({ [original]: [`static ${peer}`] }),
        },
      },
    ),
    [
      `${graphPath}: "cycles › withTypes › ${original} › static ${added}" is new since the base; ${fix}`,
    ],
  );
});

void test("a split part is never moved once its date has passed", () => {
  const fake = "pkg/src/fake-original.ts";
  const parts = (/** @type {string} */ from) => ({
    [graphPath]: {
      pureSplitsJoinCyclesUntil: "2026-01-01",
      schemaVersion: 2,
      splitParts: { [part]: from },
    },
  });
  assert.deepEqual(
    findingsAfter(
      { [fake]: lines(10, "fake"), [original]: lines(10), ...parts(fake) },
      {
        before: { [part]: lines(10, "part"), ...parts(original) },
        today: "2026-02-01",
      },
    ),
    [
      `${graphPath}: "splitParts › ${part} › ${fake}" is new since the base; ${fix}`,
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
  const before = new Map([[`cycles › ${original} › static pkg/b.ts`, 2]]);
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
    const { added, released } = splitsSince(root, "base");
    assert.deepEqual([added, released], [new Set(), new Set()]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/**
 * The findings of a change that splits the original into a part and renames
 * `one` and `two` with a line changed, in a repository whose rename limit is 1: git
 * skips the search for renames unless the check lifts the limit.
 * @param {Readonly<{ after: Counts; before: Counts }>} rules
 */
const findingsUnderRenameLimit = ({ after, before }) => {
  /** @type {ReadonlyArray<string>} */
  let findings = [];
  inRepository(
    (root, write) => {
      runIsolatedGit({
        arguments: ["config", "diff.renameLimit", "1"],
        cwd: root,
      });
      write(original, lines(10));
      write(part, lines(10, "part"));
      runIsolatedGit({ arguments: ["mv", one, oneMoved], cwd: root });
      write(oneMoved, lines(19, "one"));
      runIsolatedGit({ arguments: ["mv", two, twoMoved], cwd: root });
      write(twoMoved, lines(19, "two"));
      write(lintPath, { effectBoundaries: kept(after), schemaVersion: 2 });
      commit(root);
      findings = checkShrinkOnly(root, "base");
    },
    {
      [one]: lines(20, "one"),
      [two]: lines(20, "two"),
      ...documents({ casts: { [original]: 2 }, rules: kept(before) }),
    },
  );
  return findings;
};

void test("a low rename limit does not turn a renamed file into a new one that takes entries", () => {
  assert.deepEqual(
    findingsUnderRenameLimit({
      after: { [oneMoved]: 1, [original]: 2 },
      before: { [original]: 3 },
    }),
    [lintNew(oneMoved)],
  );
});

void test("a low rename limit does not stop a split from carrying its entries", () => {
  assert.deepEqual(
    findingsUnderRenameLimit({
      after: { [original]: 2, [part]: 1 },
      before: { [original]: 3 },
    }),
    [],
  );
});

void test("a low rename limit keeps the entries of renamed files with them", () => {
  assert.deepEqual(
    findingsUnderRenameLimit({
      after: { [oneMoved]: 1, [original]: 3, [twoMoved]: 1 },
      before: { [one]: 1, [original]: 3, [two]: 1 },
    }),
    [],
  );
});

void test("a diff that warns, as when git skips the search for renames, finds no split", () => {
  /** @param {string} stderr */
  const git = (stderr) => () => ({
    ...runGit(tmpdir(), ["--version"]),
    stderr,
    stdout: `${part}\0`,
  });
  assert.deepEqual(
    splitsSince("unused", "base", git("warning: rename detection skipped"))
      .added,
    new Set(),
  );
  assert.deepEqual(
    splitsSince("unused", "base", git("")).added,
    new Set([part]),
  );
});

const excluded = { cause: "product", owner: "web app", why: "a reason" };

/** @param {string} spec @param {string} title */
const exclusion = (spec, title) => ({
  [exclusionsPath]: { [spec]: { [title]: excluded } },
});

/** @param {string} spec @param {string} title */
const exclusionNew = (spec, title) =>
  ["cause", "owner", "why"].map(
    (field) =>
      `${exclusionsPath}: "${spec} › ${title} › ${field}" is new since the base; ${fix}`,
  );

/** @param {string} path */
const titled = (path) => `renders ${path} without error`;

void test("a web exclusion is not carried across a split by a path in its test title", () => {
  const spec = "shell/about.spec.ts";
  assert.deepEqual(
    findingsAfter(
      {
        [original]: lines(10),
        [part]: lines(10, "part"),
        ...exclusion(spec, titled(part)),
      },
      { before: exclusion(spec, titled(original)) },
    ),
    exclusionNew(spec, titled(part)),
  );
});

void test("a web exclusion is not carried to a new spec by a smaller file of the same name", () => {
  const title = "checks updates";
  assert.deepEqual(
    findingsAfter(
      {
        "brand-new.spec.ts": lines(10, "fresh"),
        "updates.spec.ts": lines(10, "root"),
        ...exclusion("brand-new.spec.ts", title),
      },
      {
        before: {
          "updates.spec.ts": lines(20, "root"),
          ...exclusion("updates.spec.ts", title),
        },
      },
    ),
    exclusionNew("brand-new.spec.ts", title),
  );
});
