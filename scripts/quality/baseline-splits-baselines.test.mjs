import assert from "node:assert/strict";
import test from "node:test";

import { carriedAcrossSplits } from "./baseline-splits.mjs";
import {
  cycle,
  exclusionsPath,
  findingsAfter,
  fix,
  graphPath,
  lines,
  lintEntry,
  original,
  part,
  peer,
} from "./baseline-splits-fixture.mjs";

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
