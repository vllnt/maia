import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import { baselines, checkShrinkOnly, growthOf } from "./shrink-only.mjs";

const fix =
  "fix the code instead; a baseline never grows (docs/contributing/development.mdx#baselines-never-grow)";

/** @param {string} path */
const covered = (path) => {
  const baseline = baselines.find((entry) => entry.path.endsWith(path));
  assert.ok(baseline, `${path} is covered`);
  return baseline;
};

const lintPolicy = covered("lint-policy-baseline.json");
const graph = covered("dependency-graph-baseline.json");
const reachable = covered("reachable-files-baseline.json");
const native = covered("native-gate-baselines.json");

/**
 * One format: the base's document, one with an entry added, one with an
 * entry removed, and the message the added entry gives.
 * @typedef {Readonly<{ added: unknown; base: unknown; baseline: Readonly<{ path: string; upgrade?: string }>; message: string; name: string; removed: unknown }>} Format
 */

/** @type {ReadonlyArray<Format>} */
const formats = [
  {
    added: { findings: ["a: turns off strict", "b: turns off strict"] },
    base: { findings: ["a: turns off strict"] },
    baseline: lintPolicy,
    message: `${lintPolicy.path}: "findings › b: turns off strict" is new since the base; ${fix}`,
    name: "a list of findings",
    removed: { findings: [] },
  },
  {
    added: { effectBoundaries: { "maia-effect/raw-promise": { "a.ts": 3 } } },
    base: { effectBoundaries: { "maia-effect/raw-promise": { "a.ts": 2 } } },
    baseline: lintPolicy,
    message: `${lintPolicy.path}: "effectBoundaries › maia-effect/raw-promise › a.ts" grew from 2 to 3; ${fix}`,
    name: "a rule ledger's counts",
    removed: { effectBoundaries: { "maia-effect/raw-promise": { "a.ts": 1 } } },
  },
  {
    added: { unreachable: { "a.ts": "kept for a test", "b.ts": "new" } },
    base: { unreachable: { "a.ts": "kept for a test" } },
    baseline: reachable,
    message: `${reachable.path}: "unreachable › b.ts" is new since the base; ${fix}`,
    name: "a map of reasons",
    removed: { unreachable: {} },
  },
  {
    added: {
      cycles: {
        withTypes: [
          { "a.ts": ["static b.ts", "type c.ts"], "b.ts": ["static a.ts"] },
        ],
      },
    },
    base: {
      cycles: {
        withTypes: [{ "a.ts": ["static b.ts"], "b.ts": ["static a.ts"] }],
      },
    },
    baseline: graph,
    message: `${graph.path}: "cycles › withTypes › a.ts › type c.ts" is new since the base; ${fix}`,
    name: "dependency cycles",
    // A cycle that loses an edge may split in two; no edge is new.
    removed: {
      cycles: {
        withTypes: [{ "a.ts": ["static b.ts"] }, { "b.ts": ["static a.ts"] }],
      },
    },
  },
  {
    added: {
      programs: {
        host: { blockers: 5, entry: "src/main.ts", scriptc: "0.5.2" },
      },
    },
    base: {
      programs: {
        host: { blockers: 4, entry: "src/main.ts", scriptc: "0.5.2" },
      },
    },
    baseline: native,
    message: `${native.path}: "programs › host › blockers" grew from 4 to 5; ${fix}`,
    name: "native program counts",
    removed: {
      programs: {
        host: { blockers: 3, entry: "src/main.ts", scriptc: "0.5.2" },
      },
    },
  },
];

formats.forEach(({ added, base, baseline, message, name, removed }) => {
  void test(`${name}: an added entry fails, naming the file, the entry and the fix`, () => {
    assert.deepEqual(growthOf(baseline, base, added), [message]);
  });

  void test(`${name}: a removed entry and an unchanged file pass`, () => {
    assert.deepEqual(growthOf(baseline, base, removed), []);
    assert.deepEqual(growthOf(baseline, base, base), []);
  });
});

void test("the schema version and a reason's text are not entries", () => {
  assert.deepEqual(
    growthOf(
      reachable,
      { schemaVersion: 1, unreachable: { "a.ts": "old reason" } },
      { schemaVersion: 2, unreachable: { "a.ts": "new reason" } },
    ),
    [],
  );
});

void test("a scriptc upgrade re-seeds the native counts, and nothing else does", () => {
  const before = { programs: { host: { blockers: 4, scriptc: "0.5.2" } } };
  const upgraded = { programs: { host: { blockers: 6, scriptc: "0.6.0" } } };
  assert.deepEqual(growthOf(native, before, upgraded), []);
  assert.equal(growthOf(lintPolicy, before, upgraded).length, 1);
});

void test("the check reads each baseline at the merge base and the file in the tree", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-shrink-only-"));
  /** @param {string} path @param {unknown} document */
  const write = (path, document) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(document));
  };
  try {
    initializeFixtureRepository(root);
    write(reachable.path, { unreachable: { "a.ts": "kept" } });
    runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
    runIsolatedGit({
      arguments: ["commit", "--quiet", "-m", "base"],
      cwd: root,
    });
    runIsolatedGit({ arguments: ["branch", "base"], cwd: root });
    assert.deepEqual(checkShrinkOnly(root, "base"), []);
    write(reachable.path, { unreachable: { "a.ts": "kept", "b.ts": "new" } });
    assert.deepEqual(checkShrinkOnly(root, "base"), [
      `${reachable.path}: "unreachable › b.ts" is new since the base; ${fix}`,
    ]);
    // A baseline the base lacks is new, and passes.
    write(native.path, { acceptedBlockers: { "SC1-a": "reviewed" } });
    assert.equal(checkShrinkOnly(root, "base").length, 1);
    assert.deepEqual(checkShrinkOnly(root, "missing"), [
      "Shrink-only baselines: no merge base with missing; fetch it",
    ]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
