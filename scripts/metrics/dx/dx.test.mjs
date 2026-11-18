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
