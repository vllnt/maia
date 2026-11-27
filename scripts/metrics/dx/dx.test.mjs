import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test, { after } from "node:test";
import { fileURLToPath, URL } from "node:url";

import { runCommand } from "../../lib/process.mjs";

import { run } from "./dx.mjs";
import { readReport } from "./report.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const entry = join(here, "dx.mjs");
const baseline = join(here, "reports", "2026-11-18-baseline.json");
const phaseExit = join(here, "reports", "2026-11-18-phase-0-exit.json");
const runsFile = join(here, "fixtures", "runs.json");
const collectArguments = [
  "--window=2026-11-11..2026-11-18",
  "--label=fixture",
  `--sha=${"a".repeat(40)}`,
  "--date=2026-11-18",
];
const directory = mkdtempSync(join(tmpdir(), "dx-cli-"));
after(() => {
  rmSync(directory, { force: true, recursive: true });
});

void test("check passes the committed baseline, which records the 18 November numbers", () => {
  const result = run(["check", baseline]);
  assert.equal(result.exitCode, 0, result.output);
  const { prCiTime } = readReport(baseline).metrics;
  assert.ok(prCiTime && "values" in prCiTime);
  assert.deepEqual(prCiTime.values, { median: 9.9, p90: 41.2 });
  assert.deepEqual(run(["gate", baseline, "--against", baseline]).exitCode, 0);
});

void test("gate fails closed on a missing, unreadable or invalid report", () => {
  const unreadable = join(directory, "unreadable.json");
  writeFileSync(unreadable, "{");
  const invalid = join(directory, "invalid.json");
  writeFileSync(invalid, "{}");
  [
    ["gate", join(directory, "absent.json"), "--against", baseline],
    ["gate", baseline, "--against", join(directory, "absent.json")],
    ["gate", unreadable, "--against", baseline],
    ["gate", invalid, "--against", baseline],
    ["gate", baseline],
    ["gate"],
    ["check", join(directory, "absent.json")],
    ["unknown"],
  ].forEach((argv) => {
    const result = run(argv);
    assert.equal(result.exitCode, 1, argv.join(" "));
    assert.notEqual(result.output, "");
  });
});

void test("collect writes a report that check and gate accept, from a file or stdin", () => {
  const collected = run(["collect", "--runs", runsFile, ...collectArguments]);
  assert.equal(collected.exitCode, 0, collected.output);
  const path = join(directory, "collected.json");
  writeFileSync(path, collected.output);
  assert.equal(run(["check", path]).exitCode, 0);
  assert.equal(run(["gate", path, "--against", path]).exitCode, 0);
  const piped = runCommand({
    arguments: [entry, "collect", "--runs", "-", ...collectArguments],
    command: process.execPath,
    cwd: here,
    input: readFileSync(runsFile, "utf8"),
  });
  assert.equal(piped.status, 0, piped.stderr);
  assert.equal(piped.stdout.trim(), collected.output);
});

void test("the command exits 1 and names the metric when a report regressed", () => {
  const report = readReport(baseline);
  const slower = {
    ...report.metrics.prCiTime,
    values: { median: 9.9, p90: 60 },
  };
  const path = join(directory, "slower.json");
  writeFileSync(
    path,
    JSON.stringify({
      ...report,
      metrics: { ...report.metrics, prCiTime: slower },
    }),
  );
  const result = runCommand({
    arguments: [entry, "gate", path, "--against", baseline],
    command: process.execPath,
    cwd: here,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /prCiTime\.p90 regressed/u);
});

/**
 * Gates a phase-exit report that follows the committed one: faster CI, and the
 * local loop metric as given.
 * @param {string} name @param {object} localLoop @param {object} [changes]
 */
const gateNextExit = (name, localLoop, changes = {}) => {
  const exit = readReport(phaseExit);
  const path = join(directory, name);
  const metrics = {
    ...exit.metrics,
    localLoop: { ...exit.metrics.localLoop, ...localLoop },
    prCiTime: { ...exit.metrics.prCiTime, values: { median: 5, p90: 9 } },
  };
  writeFileSync(path, JSON.stringify({ ...exit, ...changes, metrics }));
  return run(["gate", path, "--against", phaseExit]);
};

void test("the committed phase-exit report passes, and the next one keeps the loop time within 10% of its 181 s", () => {
  assert.equal(run(["gate", phaseExit, "--against", baseline]).exitCode, 0);
  const within = gateNextExit("199.json", { values: { median: 199 } });
  assert.equal(within.exitCode, 0, within.output);
  const slower = gateNextExit("200.json", { values: { median: 200 } });
  assert.equal(slower.exitCode, 1);
  assert.match(slower.output, /- localLoop\.median regressed/u);
});

void test("a phase-exit report with no loop time exits 1 naming it, even with an accepted exception", () => {
  const unrecorded = gateNextExit(
    "unrecorded.json",
    { reason: "not timed", status: "unmeasured" },
    {
      acceptedExceptions: [
        { metric: "localLoop", reference: "https://example.test/issues/1" },
      ],
    },
  );
  assert.equal(unrecorded.exitCode, 1);
  assert.match(
    unrecorded.output,
    /- localLoop\.median is unmeasured in a phase-exit report/u,
  );
  assert.doesNotMatch(unrecorded.output, /- localLoop\.median regressed/u);
});

/**
 * Writes the committed baseline with the given metrics unmeasured.
 * @param {string} name @param {ReadonlyArray<string>} unmeasured
 */
const reportWithout = (name, unmeasured) => {
  const report = readReport(baseline);
  const path = join(directory, name);
  const metrics = Object.fromEntries(
    Object.entries(report.metrics).map(([key, metric]) => {
      if (!unmeasured.includes(key)) return [key, metric];
      const { command, sha, unit, window } = metric;
      return [
        key,
        {
          command,
          reason: "not recorded",
          sha,
          status: "unmeasured",
          unit,
          window,
        },
      ];
    }),
  );
  writeFileSync(path, JSON.stringify({ ...report, metrics }));
  return path;
};

void test("check --require-measured exits 1 naming the canary report and each unmeasured ship metric", () => {
  /** @type {ReadonlyArray<[ReadonlyArray<string>, string | undefined]>} */
  const cases = [
    [["mergeToCanary"], "updateFailures"],
    [["updateFailures"], "mergeToCanary"],
    [["mergeToCanary", "updateFailures"], undefined],
  ];
  cases.forEach(([unmeasured, measured]) => {
    const path = reportWithout(`${unmeasured.join("-")}.json`, unmeasured);
    assert.equal(run(["check", path]).exitCode, 0);
    const result = run(["check", path, "--require-measured"]);
    assert.equal(result.exitCode, 1, unmeasured.join(" "));
    assert.ok(result.output.includes(path), result.output);
    unmeasured.forEach((metric) => {
      assert.ok(result.output.includes(metric), result.output);
    });
    if (measured !== undefined) {
      assert.ok(!result.output.includes(measured), result.output);
    }
  });
});

void test("check --require-measured passes when metrics 1 and 5 have numbers, whatever else is unmeasured", () => {
  assert.equal(run(["check", baseline, "--require-measured"]).exitCode, 0);
  const path = reportWithout("local-loop.json", ["localLoop"]);
  const result = run(["check", "--require-measured", path]);
  assert.equal(result.exitCode, 0, result.output);
});
