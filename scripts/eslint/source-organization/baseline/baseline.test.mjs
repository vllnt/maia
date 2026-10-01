import assert from "node:assert/strict";
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { withFixture } from "../testing/fixture.mjs";

import {
  baselinePath,
  compareWithBaseline,
  makeBaselineLookup,
  parseBaseline,
  serializeBaseline,
  shrinkBaseline,
  summarizeBaseline,
} from "./baseline.mjs";

const rules = new Set(["maia-source/folder-size", "maia-source/no-stutter"]);

/** @param {Readonly<Record<string, Readonly<Record<string, number>>>>} entries */
const occurrences = (entries) =>
  new Map(
    Object.entries(entries).map(([rule, counts]) => [
      rule,
      new Map(Object.entries(counts)),
    ]),
  );

const baseline = occurrences({
  ["maia-source/folder-size"]: { ["services/node/src/storage"]: 47 },
  ["maia-source/no-stutter"]: {
    ["packages/sdk/src/voice/voice-relay.ts"]: 1,
  },
});

void test("parsing rejects unknown rules, missing sections and non-positive counts", () => {
  assert.deepEqual(
    parseBaseline({ sourceOrganization: serializeBaseline(baseline) }, rules),
    baseline,
  );
  [
    {},
    { sourceOrganization: [] },
    { sourceOrganization: { ["maia-source/unknown"]: {} } },
    { sourceOrganization: { ["maia-source/no-stutter"]: { ["a.ts"]: 0 } } },
    { sourceOrganization: { ["maia-source/no-stutter"]: { ["a.ts"]: 1.5 } } },
    { sourceOrganization: { ["maia-source/no-stutter"]: ["a.ts"] } },
  ].forEach((document) => {
    assert.throws(() => parseBaseline(document, rules), TypeError);
  });
});

void test("the tree must match the baseline exactly: growth, new and stale entries fail", () => {
  assert.deepEqual(compareWithBaseline(baseline, baseline), []);
  const findings = compareWithBaseline(
    occurrences({
      ["maia-source/folder-size"]: {
        ["services/node/src/session/storage"]: 20,
        ["services/node/src/storage"]: 48,
      },
    }),
    baseline,
  );
  assert.equal(findings.length, 3);
  assert.match(
    findings[0] ?? "",
    /^services\/node\/src\/session\/storage: new maia-source\/folder-size violation; run ESLint on it and fix it/u,
  );
  assert.match(
    findings[1] ?? "",
    /^services\/node\/src\/storage: maia-source\/folder-size grew from 47 to 48 occurrences/u,
  );
  assert.equal(
    findings[2],
    `${baselinePath}: remove the resolved maia-source/no-stutter entry for packages/sdk/src/voice/voice-relay.ts`,
  );
});

void test("an entry above its current count must be lowered", () => {
  assert.deepEqual(
    compareWithBaseline(
      occurrences({
        ["maia-source/folder-size"]: { ["services/node/src/storage"]: 40 },
        ["maia-source/no-stutter"]: {
          ["packages/sdk/src/voice/voice-relay.ts"]: 1,
        },
      }),
      baseline,
    ),
    [
      `${baselinePath}: lower maia-source/folder-size for services/node/src/storage from 47 to 40`,
    ],
  );
});

void test("shrinking lowers and removes entries but never adds or raises one", () => {
  const shrunk = shrinkBaseline(
    occurrences({
      ["maia-source/folder-size"]: {
        ["services/node/src/runtime"]: 19,
        ["services/node/src/storage"]: 50,
      },
    }),
    baseline,
  );
  assert.deepEqual(serializeBaseline(shrunk), {
    ["maia-source/folder-size"]: { ["services/node/src/storage"]: 47 },
  });
});

void test("serialization is sorted and the summary counts entries by rule and workspace", () => {
  assert.deepEqual(
    Object.keys(serializeBaseline(new Map([...baseline].toReversed()))),
    ["maia-source/folder-size", "maia-source/no-stutter"],
  );
  const summary = summarizeBaseline(baseline);
  assert.match(
    summary[0] ?? "",
    /^Source-organization legacy baseline: 2 entries, 48 occurrences; it only shrinks/u,
  );
  assert.ok(
    summary.includes("  maia-source/folder-size: 1 entries, 47 occurrences"),
  );
  assert.ok(summary.includes("  packages/sdk: 1 entries, 1 occurrences"));
});

void test("the lookup reloads a changed file and fails closed without one", () =>
  withFixture((root) => {
    const file = join(root, "baseline.json");
    const allows = makeBaselineLookup(file, rules);
    assert.throws(() => allows("maia-source/no-stutter", "a.ts", 1), /ENOENT/u);
    writeFileSync(file, JSON.stringify({ sourceOrganization: {} }));
    assert.equal(allows("maia-source/no-stutter", "a.ts", 1), false);
    writeFileSync(
      file,
      JSON.stringify({
        sourceOrganization: { ["maia-source/no-stutter"]: { ["a.ts"]: 2 } },
      }),
    );
    utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    assert.equal(allows("maia-source/no-stutter", "a.ts", 2), true);
    assert.equal(allows("maia-source/no-stutter", "a.ts", 3), false);
  }));
