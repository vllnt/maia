import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  createSnapshot,
  measureInterleaved,
  mergeSamples,
  parseRuns,
  suiteCollectors,
  withThrowawayHome,
} from "./collect.mjs";

/** @typedef {import("./collect.mjs").CollectContext} CollectContext */

void test("merges repeated samples into medians and keeps a missing metric missing", () => {
  assert.deepEqual(
    mergeSamples([
      { metric: "cli.start.help.ms", value: 70 },
      { metric: "cli.start.version.ms", value: 50 },
      { metric: "cli.start.help.ms", value: 60 },
      { metric: "cli.start.help.ms", value: 65 },
      { metric: "dx.typecheck.s", subject: "@maiaos/sdk", value: 4 },
      {
        metric: "cli.start.version.ms",
        reason: "maia --version failed",
        status: "unavailable",
      },
    ]),
    [
      { metric: "cli.start.help.ms", samples: [70, 60, 65], value: 65 },
      {
        metric: "cli.start.version.ms",
        reason: "maia --version failed",
        status: "unavailable",
      },
      {
        metric: "dx.typecheck.s",
        samples: [4],
        subject: "@maiaos/sdk",
        value: 4,
      },
    ],
  );
});

/** @param {string} root @returns {CollectContext} */
const context = (root) => ({ home: "/tmp/home", root, workspaces: [] });

void test("interleaves base and head after a warm-up of each", () => {
  /** @type {Array<string>} */
  const calls = [];
  const collector = {
    runs: 3,
    sample: (/** @type {CollectContext} */ { root }) => {
      calls.push(root);
      return [{ metric: "cli.start.help.ms", value: calls.length }];
    },
    warmup: true,
  };
  const pair = measureInterleaved({
    base: context("base"),
    collector,
    head: context("head"),
  });
  const order = "base head base head head base base head";
  assert.equal(calls.join(" "), order);
  assert.deepEqual(pair.base, [
    { metric: "cli.start.help.ms", samples: [3, 6, 7], value: 6 },
  ]);
  assert.deepEqual(pair.head, [
    { metric: "cli.start.help.ms", samples: [4, 5, 8], value: 5 },
  ]);
});

void test("compares a suite that runs once with two rounds per side", () => {
  const pair = measureInterleaved({
    base: context("base"),
    collector: {
      runs: 1,
      sample: () => [{ metric: "port_lease.acquire.p95.ms", value: 1 }],
      warmup: false,
    },
    head: context("head"),
  });
  assert.deepEqual(pair.base, [
    { metric: "port_lease.acquire.p95.ms", samples: [1, 1], value: 1 },
  ]);
});

void test("measures exact metrics once per side", () => {
  const exact = measureInterleaved({
    base: context("base"),
    collector: {
      exact: ({ root }) => [{ metric: "tests.files", subject: root, value: 1 }],
    },
    head: context("head"),
  });
  assert.deepEqual(exact, {
    base: [{ metric: "tests.files", subject: "base", value: 1 }],
    head: [{ metric: "tests.files", subject: "head", value: 1 }],
  });
});

void test("collects every suite of the catalog", () => {
  assert.deepEqual(Object.keys(suiteCollectors).toSorted(), [
    "coverage",
    "dx",
    "health",
    "lab",
    "lists",
    "node",
    "observation",
    "size",
    "startup",
    "terminal",
  ]);
});

void test("parses --runs and rejects out-of-range values", () => {
  assert.deepEqual(parseRuns(), {});
  assert.deepEqual(parseRuns("12"), { runs: 12 });
  ["0", "101", "1.5", "ten"].forEach((value) => {
    assert.throws(() => parseRuns(value), /--runs must be an integer/u);
  });
});

void test("stamps a snapshot with its revision, dirty state and machine", (context_) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-snapshot-"));
  context_.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  runIsolatedGit({
    arguments: ["commit", "--allow-empty", "--quiet", "-m", "fixture"],
    cwd: root,
  });
  const revision = runIsolatedGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  }).trim();
  const measurements = [{ metric: "lint.baseline.findings", value: 43 }];
  const clean = createSnapshot({ measurements, root, suites: ["health"] });
  assert.deepEqual(clean.source, { dirty: false, revision });
  assert.equal(clean.schema, "maia.metrics/v1");
  assert.deepEqual(clean.measurements, measurements);
  writeFileSync(join(root, "untracked.txt"), "x\n");
  assert.equal(
    createSnapshot({ measurements, root, suites: ["health"] }).source.dirty,
    true,
  );
});

void test("gives work a throwaway MAIA_HOME and removes it", () => {
  const home = withThrowawayHome((path) => {
    assert.match(path, /maia-metrics-home-/u);
    return path;
  });
  assert.throws(() => mkdtempSync(join(home, "x")));
});
