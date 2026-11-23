import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test, { after } from "node:test";
import { fileURLToPath, URL } from "node:url";

import { runCommand } from "../../lib/process.mjs";

import { run } from "./dx.mjs";

const entry = fileURLToPath(new URL("dx.mjs", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "dx-target-"));
after(() => {
  rmSync(directory, { force: true, recursive: true });
});

const minute = 60_000;
const day = Date.parse("2026-11-20T00:00:00Z");

/** @param {number} hour @param {number} minutes */
const at = (hour, minutes) =>
  new Date(day + hour * 60 * minute + minutes * minute).toISOString();

/** @param {string} name @param {readonly [number, number, number]} span the hour, start and end minute @param {Record<string, unknown>} [changes] */
const job = (name, [hour, start, end], changes = {}) => ({
  completedAt: at(hour, end),
  conclusion: "success",
  name,
  startedAt: at(hour, start),
  ...changes,
});

/**
 * A pull request run that began at `hour` and took `wall` minutes: a 4 minute
 * quality job from minute 1 and the result job in the last minute, plus any
 * `extra` jobs.
 * @param {number} hour @param {number} wall @param {ReadonlyArray<unknown>} [extra]
 */
const ciRun = (hour, wall, extra = []) => ({
  createdAt: at(hour, 0),
  jobs: [
    job("Format, lint, typecheck, build", [hour, 1, 5]),
    job("CI result", [hour, wall - 1, wall]),
    ...extra,
  ],
  updatedAt: at(hour, wall),
});

/** @param {ReadonlyArray<number>} walls @param {(hour: number) => ReadonlyArray<unknown>} [extra] @returns {unknown[]} */
const runsOf = (walls, extra = () => []) =>
  walls.map((wall, hour) => ciRun(hour, wall, extra(hour)));

/** @param {unknown} runs */
const file = (runs) => {
  const path = join(directory, `runs-${String(Math.random())}.json`);
  writeFileSync(path, JSON.stringify(runs));
  return path;
};

/** @param {unknown} runs */
const target = (runs) => run(["target", "--runs", file(runs)]);

const six = Array.from({ length: 10 }, () => 6);

void test("every target met exits 0, from a file or stdin, and tells the waiting share as information", () => {
  const result = target(runsOf(six));
  assert.equal(result.exitCode, 0, result.output);
  assert.match(result.output, /CI time over 10 runs/u);
  assert.match(result.output, /median\s+6 min\s+8 min\s+met/u);
  assert.match(result.output, /p90\s+6 min\s+15 min\s+met/u);
  assert.match(
    result.output,
    /slowest required job\s+4 min\s+10 min\s+met\s+Format, lint, typecheck, build/u,
  );
  assert.match(
    result.output,
    /Information, not a verdict: 17% of the wall time/u,
  );
  const piped = runCommand({
    arguments: [entry, "target", "--runs", "-"],
    command: process.execPath,
    cwd: directory,
    input: JSON.stringify(runsOf(six)),
  });
  assert.equal(piped.status, 0, piped.stderr);
  assert.equal(piped.stdout.trim(), result.output);
});

void test("the waiting share counts every minute in which no job ran, between jobs too", () => {
  // Each 6 minute run: quality from minute 1 to 2, the result job in the last
  // minute, and no job running for the 3 minutes between them.
  const result = target(
    six.map((wall, hour) => ({
      createdAt: at(hour, 0),
      jobs: [
        job("Format, lint, typecheck, build", [hour, 1, 2]),
        job("CI result", [hour, 5, 6]),
      ],
      updatedAt: at(hour, wall),
    })),
  );
  assert.equal(result.exitCode, 0, result.output);
  assert.match(
    result.output,
    /Information, not a verdict: 67% of the wall time no job was running/u,
  );
});

void test("a median over 8 minutes exits 1 naming the median and the slowest required job", () => {
  const result = target(runsOf(Array.from({ length: 10 }, () => 9)));
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /median 9 min is over 8 min/u);
  assert.doesNotMatch(result.output, /p90 .* is over/u);
  assert.match(
    result.output,
    /slowest required job: Format, lint, typecheck, build, 4 min/u,
  );
});

void test("a p90 over 15 minutes exits 1 naming the p90, not the median", () => {
  const result = target(runsOf([6, 6, 6, 6, 6, 6, 6, 6, 20, 20]));
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /p90 20 min is over 15 min/u);
  assert.doesNotMatch(result.output, /median .* is over/u);
  assert.match(result.output, /slowest required job: /u);
});

void test("a required job over 10 minutes exits 1 naming the job and its minutes", () => {
  const slow = job("Package tests (2/4)", [3, 1, 12.5]);
  const result = target(
    runsOf([6, 6, 6, 13, 6, 6, 6, 6, 6, 6], (hour) =>
      hour === 3 ? [slow] : [],
    ),
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /slowest required job 11\.5 min is over 10 min/u);
  assert.match(
    result.output,
    /slowest required job: Package tests \(2\/4\), 11\.5 min/u,
  );
});

void test("each target is a limit: exactly 8, 15 and 10 minutes pass", () => {
  const ten = job("Package tests (1/4)", [9, 1, 11]);
  const result = target(
    runsOf([8, 8, 8, 8, 8, 8, 8, 8, 15, 15], (hour) =>
      hour === 9 ? [ten] : [],
    ),
  );
  assert.equal(result.exitCode, 0, result.output);
  assert.match(result.output, /median\s+8 min\s+8 min\s+met/u);
  assert.match(result.output, /p90\s+15 min\s+15 min\s+met/u);
  assert.match(result.output, /slowest required job\s+10 min\s+10 min\s+met/u);
});

void test("skipped jobs and the cancel watchers do not count as required jobs", () => {
  const result = target(
    runsOf(six, (hour) => [
      job("Cancel the run if Package tests fails", [hour, 0, 20]),
      {
        completedAt: "0001-01-01T00:00:00Z",
        conclusion: "skipped",
        name: "macOS process host",
        startedAt: "0001-01-01T00:00:00Z",
      },
      { conclusion: "skipped", name: "Client renderer E2E" },
      job("Package tests (3/4)", [hour, 1, 40], { conclusion: "cancelled" }),
    ]),
  );
  assert.equal(result.exitCode, 0, result.output);
  assert.match(
    result.output,
    /slowest required job\s+4 min\s+10 min\s+met\s+Format, lint, typecheck, build/u,
  );
});

void test("fewer than 10 runs is an error, never a pass", () => {
  const result = target(runsOf(six.slice(1)));
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /Cannot judge: 9 runs, at least 10 are needed/u);
  assert.equal(target([]).exitCode, 1);
  assert.equal(target({ runs: [] }).exitCode, 1);
});

void test("a run without job times is an error naming the run, never a pass", () => {
  const withoutEnd = runsOf(six);
  withoutEnd[4] = ciRun(4, 6, [
    job("Package tests (1/4)", [4, 1, 2], { completedAt: undefined }),
  ]);
  const withoutJobs = runsOf(six);
  withoutJobs[6] = { ...ciRun(6, 6), jobs: [] };
  const withoutRunTimes = runsOf(six);
  withoutRunTimes[0] = { jobs: ciRun(0, 6).jobs };
  [withoutEnd, withoutJobs, withoutRunTimes].forEach((runs, index) => {
    const result = target(runs);
    assert.equal(result.exitCode, 1, String(index));
    assert.match(result.output, /Cannot judge: run \d needs/u, String(index));
  });
});

void test("target fails closed on a missing, unreadable or unset input", () => {
  const unreadable = join(directory, "unreadable.json");
  writeFileSync(unreadable, "{");
  [
    ["target"],
    ["target", "--runs", join(directory, "absent.json")],
    ["target", "--runs", unreadable],
  ].forEach((argv) => {
    const result = run(argv);
    assert.equal(result.exitCode, 1, argv.join(" "));
    assert.notEqual(result.output, "");
  });
});
