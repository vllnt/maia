import assert from "node:assert/strict";
import test from "node:test";

import {
  abroad,
  documents,
  findingsAfter,
  fix,
  isNew,
  kept,
  lines,
  lintEntry,
  lintNew,
  lintPath,
  one,
  oneMoved,
  original,
  part,
  sibling,
  two,
  twoMoved,
} from "./testing/fixture.mjs";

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

/**
 * A file of `folder`, which holds no package at the base, renamed to `to`
 * at 14 lines while `folder` gains a package.json, and a `newPart` that
 * takes its entries.
 * @param {string} folder @param {string} to @param {string} newPart
 */
const renamedOutOfNewPackage = (folder, to, newPart) => {
  const old = `${folder}/original.ts`;
  return findingsAfter(
    {
      [`${folder}/package.json`]: { name: "gained" },
      [newPart]: lines(10, "new"),
      [old]: undefined,
      [to]: lines(14, "old"),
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

void test("a smaller file renamed out of a folder that gains a package keeps the package it had", () => {
  assert.deepEqual(
    renamedOutOfNewPackage(
      "pkg/sub",
      "pkg/src/moved.ts",
      "pkg/src/brand-new.ts",
    ),
    [],
  );
});

void test("a smaller file renamed to another package hands nothing to a new file of the package its old folder gains", () => {
  assert.deepEqual(
    renamedOutOfNewPackage(
      "pkg/sub",
      "other/src/moved.ts",
      "pkg/sub/brand-new.ts",
    ),
    [lintNew("pkg/sub/brand-new.ts")],
  );
});

void test("a smaller file renamed to the root package hands nothing to a new file of the package its old folder gains", () => {
  assert.deepEqual(
    renamedOutOfNewPackage("tools", "scripts/moved.ts", "tools/brand-new.ts"),
    [lintNew("tools/brand-new.ts")],
  );
});
