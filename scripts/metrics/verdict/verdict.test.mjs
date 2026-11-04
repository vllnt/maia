import assert from "node:assert/strict";
import test from "node:test";

import { findMetric } from "../catalog/index.mjs";
import { summarize } from "../statistics/index.mjs";

import { compareMeasurement, compareSnapshots, exceeds } from "./verdict.mjs";

/** @typedef {import("../snapshot/index.mjs").Measurement} Measurement */
/** @typedef {import("../snapshot/index.mjs").Snapshot} Snapshot */
/** @typedef {"package.pack.bytes" | "package.pack.files" | "package.pack.unpacked_bytes"} PackMetric */

/**
 * @param {ReadonlyArray<Measurement>} measurements
 * @param {Readonly<{ platform?: string; revision?: string }>} [options]
 * @returns {Snapshot}
 */
const snapshot = (
  measurements,
  { platform = "linux", revision = "a" } = {},
) => ({
  createdAt: "2026-10-02T00:00:00.000Z",
  environment: {
    arch: "x64",
    ci: true,
    cpuCount: 4,
    cpuModel: "runner",
    loadAverage: [0, 0, 0],
    memoryBytes: 1,
    node: "v24.22.1",
    platform,
  },
  measurements,
  schema: "maia.metrics/v1",
  source: { dirty: false, revision: revision.repeat(40) },
  suites: ["size", "health", "startup"],
});

/**
 * @param {Measurement | undefined} base @param {Measurement | undefined} head
 * @param {Readonly<{ acceptances?: ReadonlyMap<string, string>; mode?: "same-machine" | "stored"; platformsDiffer?: boolean }>} [options]
 */
const verdict = (base, head, options = {}) =>
  compareMeasurement({
    acceptances: options.acceptances ?? new Map(),
    base,
    head,
    mode: options.mode ?? "same-machine",
    platformsDiffer: options.platformsDiffer ?? false,
  });

/** @param {number} value */
const cli = (value) => ({ metric: "cli.standalone.bytes", value });

void test("a threshold needs both its absolute and its relative change", () => {
  const threshold = { absolute: 1024, relative: 0.05 };
  assert.equal(exceeds(threshold, 1024, 10_000), true);
  assert.equal(exceeds(threshold, 1023, 10), false);
  assert.equal(exceeds(threshold, 2048, 1_000_000), false);
  assert.equal(exceeds(threshold, 1, 0), false);
  assert.equal(exceeds({ absolute: 1, relative: 0 }, 1, 0), true);
  assert.equal(exceeds(undefined, 1e9, 1), false);
});

void test("grades an exact size change against the pull request budget", () => {
  // cli.standalone.bytes warns past 1 KiB and fails past 2 KiB (one pull request).
  assert.equal(verdict(cli(259_640), cli(259_640)).verdict, "unchanged");
  assert.equal(verdict(cli(259_640), cli(259_000)).verdict, "better");
  assert.equal(verdict(cli(259_640), cli(260_000)).verdict, "worse");
  assert.equal(verdict(cli(259_640), cli(259_640 + 1024)).verdict, "warn");
  assert.equal(verdict(cli(259_640), cli(259_640 + 2048)).verdict, "warn");
  const failed = verdict(cli(259_640), cli(259_640 + 2049));
  assert.equal(failed.verdict, "fail");
  assert.equal(failed.delta, 2049);
  assert.ok(Math.abs((failed.relative ?? 0) - 2049 / 259_640) < 1e-12);
});

/** @param {PackMetric} metric @param {number} value */
const packed = (metric, value) => ({ metric, subject: "@maiaos/cli", value });

/** @param {PackMetric} metric @param {number} growth */
const packVerdict = (metric, growth) =>
  verdict(packed(metric, 500_000), packed(metric, 500_000 + growth)).verdict;

void test("budgets a pack by bytes, unpacked bytes and files", () => {
  assert.deepEqual(
    [
      packVerdict("package.pack.bytes", 2048),
      packVerdict("package.pack.bytes", 2049),
      packVerdict("package.pack.unpacked_bytes", 2048),
      packVerdict("package.pack.unpacked_bytes", 2049),
      packVerdict("package.pack.files", 8),
      packVerdict("package.pack.files", 9),
    ],
    ["warn", "fail", "warn", "fail", "warn", "fail"],
  );
});

void test("a commit trailer accepts a failure or a warning, and nothing else", () => {
  const acceptances = new Map([["cli.standalone.bytes", "the hold command"]]);
  assert.deepEqual(
    [cli(290_000), cli(262_000), cli(260_000)].map(
      (head) => verdict(cli(259_640), head, { acceptances }).verdict,
    ),
    ["accepted", "accepted", "worse"],
  );
  assert.equal(
    verdict(cli(259_640), cli(290_000), { acceptances }).note,
    "accepted: the hold command",
  );
});

void test("a trailer accepts a pack over budget by its exact key alone", () => {
  const base = packed("package.pack.bytes", 500_000);
  const head = packed("package.pack.bytes", 510_000);
  const accepted = (/** @type {string} */ key) =>
    verdict(base, head, { acceptances: new Map([[key, "the hold command"]]) })
      .verdict;
  assert.equal(accepted("package.pack.bytes[@maiaos/cli]"), "accepted");
  assert.equal(accepted("package.pack.bytes"), "fail");
  assert.equal(accepted("package.pack.bytes[@maiaos/sdk]"), "fail");
});

const production = {
  metric: "dependencies.production",
  subject: "@maiaos/cli",
};

/** A new production dependency under an acceptance for `key`. @param {string} key */
const accepting = (key) =>
  verdict(
    { ...production, value: 4 },
    { ...production, value: 5 },
    { acceptances: new Map([[key, "an approved dependency"]]) },
  ).verdict;

void test("a trailer accepts the exact subject it names alone", () => {
  assert.equal(accepting("dependencies.production[@maiaos/sdk]"), "fail");
  assert.equal(accepting("dependencies.production[@maiaos/cli]"), "accepted");
  assert.equal(accepting("dependencies.production"), "fail");
});

void test("a metric whose better direction is higher warns when it falls", () => {
  const tests = { metric: "tests.declared", subject: "@maiaos/cli" };
  assert.equal(
    verdict({ ...tests, value: 264 }, { ...tests, value: 263 }).verdict,
    "warn",
  );
  assert.equal(
    verdict({ ...tests, value: 264 }, { ...tests, value: 270 }).verdict,
    "better",
  );
});

/** @param {ReadonlyArray<number>} samples */
const help = (samples) => ({
  metric: "cli.start.help.ms",
  samples: /** @type {readonly [number, ...number[]]} */ (samples),
  value: samples[0] ?? 0,
});

const steady = help([60, 61, 62, 61, 60, 62, 61, 60]);

void test("tests interleaved wall time with Welch's t-test", () => {
  const slower = verdict(steady, help([70, 71, 72, 71, 70, 72, 71, 70]));
  assert.equal(slower.verdict, "warn");
  assert.ok((slower.pValue ?? 1) < 0.001);
  assert.ok((slower.interval?.lower ?? 0) > 0.1);
  assert.equal(slower.base, 60.875);
  const noisy = verdict(steady, help([55, 75, 58, 70, 52, 77, 60, 66]));
  assert.equal(noisy.verdict, "unchanged", "not significant");
  const tiny = verdict(steady, help([61, 62, 63, 62, 61, 63, 62, 61]));
  assert.equal(tiny.verdict, "unchanged", "significant but below 5%");
  assert.equal(
    verdict(steady, help([50, 51, 52, 51, 50, 52, 51, 50])).verdict,
    "better",
  );
  assert.equal(verdict(help([60]), help([70])).verdict, "insufficient");
});

void test("wall time from another run only trends, and its change never fails", () => {
  const stored = verdict(help([60, 61]), help([90, 91]), { mode: "stored" });
  assert.equal(stored.verdict, "trend");
  assert.equal(stored.delta, 30);
  const accepted = verdict(help([60, 61, 60, 61]), help([90, 91, 90, 91]), {
    acceptances: new Map([["cli.start.help.ms", "a heavier help index"]]),
  });
  assert.equal(accepted.verdict, "accepted");
});

/** @param {ReadonlyArray<number>} bytes as fractions of the accepted value */
const nodeBase = (bytes) => {
  const accepted = findMetric("terminal.node.base.bytes")?.ceiling?.accepted;
  assert.ok(accepted !== undefined);
  /** @type {ReadonlyArray<number>} */
  const samples = bytes.map((fraction) => Math.round(fraction * accepted));
  return {
    metric: "terminal.node.base.bytes",
    samples: /** @type {readonly [number, ...number[]]} */ (samples),
    value: summarize(samples).median,
  };
};

void test("the Node's idle base fails more than 10% above its accepted value, whatever the base measured (D-177)", () => {
  // Two PRs of +9% each: the second one compares well with its base.
  const once = nodeBase([1.089, 1.09, 1.091]);
  const twice = nodeBase([1.187, 1.188, 1.189]);
  const failed = verdict(once, twice);
  assert.equal(failed.verdict, "fail");
  assert.match(failed.note ?? "", /10% above the accepted/u);
  assert.equal(failed.base, once.value, "the base stays beside it");
  assert.equal(failed.delta, twice.value - once.value);
  assert.equal(verdict(undefined, twice).verdict, "fail", "a new metric");
  assert.equal(verdict(once, twice, { mode: "stored" }).verdict, "fail");
  assert.equal(
    verdict(once, nodeBase([1.11])).verdict,
    "fail",
    "one sample, with no significance test",
  );
  const accepted = verdict(once, twice, {
    acceptances: new Map([["terminal.node.base.bytes", "a new cache"]]),
  });
  assert.equal(accepted.verdict, "accepted");
  assert.match(accepted.note ?? "", /^accepted: a new cache; past /u);
  assert.equal(accepted.base, once.value);
});

void test("below its ceiling, the Node's idle base against the base checkout is a report line, never a warning or a failure", () => {
  const once = nodeBase([1.089, 1.09, 1.091]);
  assert.equal(
    verdict(nodeBase([0.99, 1, 1.01]), once).verdict,
    "unchanged",
    "+9% over the base",
  );
  assert.equal(
    verdict(nodeBase([0.899, 0.9, 0.901]), nodeBase([1.049, 1.05, 1.051]))
      .verdict,
    "unchanged",
    "+17% over the base warns nowhere: the ceiling is the rule",
  );
  assert.equal(verdict(once, once, { mode: "stored" }).verdict, "trend");
});

void test("reports unavailable, platform-bound and uncatalogued metrics", () => {
  const missing = verdict(
    {
      metric: "cli.standalone.bytes",
      reason: "not built",
      status: "unavailable",
    },
    cli(1),
  );
  assert.deepEqual(
    [missing.verdict, missing.note],
    ["unavailable", "not built"],
  );
  const install = { metric: "repository.install.bytes" };
  const platforms = verdict(
    { ...install, value: 1 },
    { ...install, value: 9e9 },
    {
      platformsDiffer: true,
    },
  );
  assert.equal(platforms.verdict, "not comparable");
  const retired = { metric: "retired.metric" };
  assert.equal(
    verdict({ ...retired, value: 1 }, { ...retired, value: 2 }).verdict,
    "trend",
  );
});

void test("a trailer accepts a head the base could not measure, a change of unit", () => {
  const unmeasured = {
    metric: "cli.standalone.bytes",
    reason: "maia.payload.meta.json is missing",
    status: /** @type {const} */ ("unavailable"),
  };
  const acceptances = new Map([["cli.standalone.bytes", "the unit changes"]]);
  const accepted = verdict(unmeasured, cli(292_612), { acceptances });
  assert.deepEqual(
    [accepted.verdict, accepted.note],
    ["accepted", "accepted: the unit changes"],
  );
  assert.equal(verdict(unmeasured, cli(292_612)).verdict, "unavailable");
  assert.equal(
    verdict(unmeasured, unmeasured, { acceptances }).verdict,
    "unavailable",
    "a head that cannot measure either is not accepted",
  );
});

void test("compares snapshots, marks new and removed metrics, and sorts by urgency", () => {
  const rows = compareSnapshots({
    base: snapshot([
      cli(259_640),
      { metric: "lint.baseline.findings", value: 43 },
    ]),
    head: snapshot(
      [
        { metric: "lint.baseline.findings", value: 44 },
        { metric: "source.baseline.entries", value: 484 },
      ],
      { revision: "b" },
    ),
    mode: "stored",
  });
  assert.deepEqual(
    rows.map(({ key, verdict: result }) => [key, result]),
    [
      ["lint.baseline.findings", "fail"],
      ["source.baseline.entries", "new"],
      ["cli.standalone.bytes", "removed"],
    ],
  );
});

void test("does not compare a platform-bound metric across platforms", () => {
  const crossPlatform = compareSnapshots({
    base: snapshot([{ metric: "repository.install.bytes", value: 1 }]),
    head: snapshot([{ metric: "repository.install.bytes", value: 2 }], {
      platform: "darwin",
    }),
    mode: "stored",
  });
  assert.equal(crossPlatform[0]?.verdict, "not comparable");
});

void test("fails an exact metric the head can no longer measure", () => {
  const lost = verdict(cli(259_640), {
    metric: "cli.standalone.bytes",
    reason: "apps/cli/dist/bin/maia.mjs is missing",
    status: "unavailable",
  });
  assert.deepEqual(
    [lost.verdict, lost.note],
    ["fail", "no longer measured: apps/cli/dist/bin/maia.mjs is missing"],
  );
  const timing = verdict(help([60, 61]), {
    metric: "cli.start.help.ms",
    reason: "maia help failed",
    status: "unavailable",
  });
  assert.equal(timing.verdict, "unavailable");
});

void test("grades a new package from zero, and other new measurements as new", () => {
  const exportBytes = { metric: "protocol.declarations.bytes" };
  const rows = compareSnapshots({
    base: snapshot([
      { metric: "dependencies.production", subject: "@maiaos/cli", value: 4 },
      { ...exportBytes, subject: ".", value: 1_030_529 },
    ]),
    head: snapshot([
      { metric: "dependencies.production", subject: "@maiaos/cli", value: 4 },
      { metric: "dependencies.production", subject: "@maiaos/new", value: 3 },
      { metric: "tests.files", subject: "@maiaos/new", value: 2 },
      { ...exportBytes, subject: ".", value: 1_030_529 },
      { ...exportBytes, subject: "./new-scope", value: 38_165 },
    ]),
    mode: "stored",
  });
  assert.deepEqual(
    rows.map(({ key, verdict: result }) => [key, result]),
    [
      ["dependencies.production[@maiaos/new]", "fail"],
      ["protocol.declarations.bytes[./new-scope]", "new"],
      ["tests.files[@maiaos/new]", "new"],
      ["dependencies.production[@maiaos/cli]", "unchanged"],
      ["protocol.declarations.bytes[.]", "unchanged"],
    ],
  );
});
