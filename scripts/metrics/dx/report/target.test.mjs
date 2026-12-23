import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test, { after } from "node:test";
import { fileURLToPath, URL } from "node:url";

import { runCommand } from "../../../lib/process.mjs";
import { run } from "../dx.mjs";

const entry = fileURLToPath(new URL("../dx.mjs", import.meta.url));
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

// A planted workflow: scope, then quality and its metrics in one branch, the
// test matrix and the other gates in parallel branches, then the result job.
const workflow = `
jobs:
  scope:
    name: Decide which jobs run
  quality:
    name: Format, lint, typecheck, build
    needs: scope
  metrics:
    name: Metrics
    needs: [scope, quality]
  test:
    name: Package tests (\${{ matrix.shard }})
    needs: scope
    strategy:
      matrix:
        include:
          - shard: 1/4
          - shard: 2/4
          - shard: 3/4
  client-e2e:
    name: Client renderer E2E
    needs: scope
  macos:
    name: macOS process host
    needs: scope
  result:
    name: CI result
    needs: [scope, quality, metrics, test, client-e2e, macos]
  cancel-after-test:
    name: Cancel the run if Package tests fails
    needs: test
`;

/**
 * A pull request run that began at `hour` and whose `work` minutes all lie on
 * one chain: scope for a minute, quality and metrics for half the rest each,
 * the result job for the last minute. `queue` minutes pass between scope and
 * quality, waiting for a runner. `extra` adds jobs.
 * @param {number} hour @param {number} work
 * @param {Readonly<{ extra?: ReadonlyArray<unknown>; queue?: number }>} [options]
 */
const ciRun = (hour, work, { extra = [], queue = 0 } = {}) => {
  const half = (work - 2) / 2;
  const quality = 1 + queue;
  return {
    createdAt: at(hour, 0),
    jobs: [
      job("Decide which jobs run", [hour, 0, 1]),
      job("Format, lint, typecheck, build", [hour, quality, quality + half]),
      job("Metrics", [hour, quality + half, quality + 2 * half]),
      job("CI result", [hour, quality + 2 * half, quality + 2 * half + 1]),
      ...extra,
    ],
    updatedAt: at(hour, queue + work),
  };
};

/** @param {ReadonlyArray<number>} works @param {(hour: number) => ReadonlyArray<unknown>} [extra] @returns {unknown[]} */
const runsOf = (works, extra = () => []) =>
  works.map((work, hour) => ciRun(hour, work, { extra: extra(hour) }));

/** @param {string} name @param {unknown} content */
const file = (name, content) => {
  const path = join(directory, `${name}-${String(Math.random())}`);
  writeFileSync(
    path,
    typeof content === "string" ? content : JSON.stringify(content),
  );
  return path;
};

const plantedWorkflow = file("ci.yml", workflow);

/** @param {unknown} runs @param {string} [graph] */
const target = (runs, graph = plantedWorkflow) =>
  run(["target", "--runs", file("runs.json", runs), "--workflow", graph]);

const ten = (/** @type {number} */ value) =>
  Array.from({ length: 10 }, () => value);

void test("every target met exits 0, from a file or stdin, and tells the wall time as information", () => {
  const result = target(runsOf(ten(6)));
  assert.equal(result.exitCode, 0, result.output);
  assert.match(result.output, /CI job work over 10 runs \(D-446\)/u);
  assert.match(result.output, /needs graph of .*ci\.yml/u);
  assert.match(result.output, /median\s+6 min\s+8 min\s+met/u);
  assert.match(result.output, /p90\s+6 min\s+15 min\s+met/u);
  assert.match(
    result.output,
    /slowest required job\s+2 min\s+10 min\s+met\s+Format, lint, typecheck, build/u,
  );
  assert.match(
    result.output,
    /Information, not a verdict: wall time \(created to last update\) median 6 min, p90 6 min; 0% of the wall time/u,
  );
  const piped = runCommand({
    arguments: [entry, "target", "--runs", "-", "--workflow", plantedWorkflow],
    command: process.execPath,
    cwd: directory,
    input: JSON.stringify(runsOf(ten(6))),
  });
  assert.equal(piped.status, 0, piped.stderr);
  assert.equal(piped.stdout.trim(), result.output);
});

void test("a job that queued 20 minutes and worked 2 counts its 2 minutes: the queue is information", () => {
  // Each run: 6 minutes of job work and 20 minutes of quality waiting for a
  // runner, so 26 minutes of wall time.
  const result = target(
    Array.from({ length: 10 }, (_, hour) => ciRun(hour, 6, { queue: 20 })),
  );
  assert.equal(result.exitCode, 0, result.output);
  assert.match(result.output, /median\s+6 min\s+8 min\s+met/u);
  assert.match(result.output, /p90\s+6 min\s+15 min\s+met/u);
  assert.match(
    result.output,
    /wall time \(created to last update\) median 26 min, p90 26 min; 77% of the wall time no job was running/u,
  );
});

void test("two branches in parallel: the critical path is the longer branch, not their sum", () => {
  // Quality and metrics take 2 + 2 minutes; the test matrix runs beside them,
  // its slowest shard 8 minutes; the result job waits 3 minutes for a runner.
  // Path: scope 1 + test 8 + result 1 = 10; the short branch gives 6, the sum
  // of all jobs 15 and the wall time 13.
  const runs = Array.from({ length: 10 }, (_, hour) => ({
    createdAt: at(hour, 0),
    jobs: [
      job("Decide which jobs run", [hour, 0, 1]),
      job("Format, lint, typecheck, build", [hour, 1, 3]),
      job("Metrics", [hour, 3, 5]),
      job("Package tests (1/4)", [hour, 1, 9]),
      job("Package tests (2/4)", [hour, 1, 2]),
      job("CI result", [hour, 12, 13]),
      { conclusion: "skipped", name: "Package tests (3/4)" },
      { conclusion: "skipped", name: "Client renderer E2E" },
    ],
    updatedAt: at(hour, 13),
  }));
  const result = target(runs);
  assert.equal(result.exitCode, 1, result.output);
  assert.match(result.output, /median\s+10 min\s+8 min\s+missed/u);
  assert.match(result.output, /median 10 min is over 8 min/u);
  assert.match(result.output, /wall time .* median 13 min/u);
  assert.match(
    result.output,
    /slowest required job: Package tests \(1\/4\), 8 min/u,
  );
});

void test("a median over 8 minutes exits 1 naming the median and the slowest required job", () => {
  const result = target(runsOf(ten(9)));
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /median 9 min is over 8 min/u);
  assert.doesNotMatch(result.output, /p90 .* is over/u);
  assert.match(
    result.output,
    /slowest required job: Format, lint, typecheck, build, 3\.5 min/u,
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
  const result = target(runsOf(ten(6), (hour) => (hour === 3 ? [slow] : [])));
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /slowest required job 11\.5 min is over 10 min/u);
  assert.match(
    result.output,
    /slowest required job: Package tests \(2\/4\), 11\.5 min/u,
  );
});

void test("each target is a limit: exactly 8, 15 and 10 minutes pass", () => {
  const shard = job("Package tests (1/4)", [9, 1, 11]);
  const result = target(
    runsOf([8, 8, 8, 8, 8, 8, 8, 8, 15, 15], (hour) =>
      hour === 9 ? [shard] : [],
    ),
  );
  assert.equal(result.exitCode, 0, result.output);
  assert.match(result.output, /median\s+8 min\s+8 min\s+met/u);
  assert.match(result.output, /p90\s+15 min\s+15 min\s+met/u);
  assert.match(result.output, /slowest required job\s+10 min\s+10 min\s+met/u);
});

void test("skipped jobs and the cancel watchers count 0 and are not required jobs", () => {
  const result = target(
    runsOf(ten(6), (hour) => [
      job("Cancel the run if Package tests fails", [hour, 0, 20]),
      {
        completedAt: "0001-01-01T00:00:00Z",
        conclusion: "skipped",
        name: "macOS process host",
        startedAt: "0001-01-01T00:00:00Z",
      },
      { conclusion: "skipped", name: "Client renderer E2E" },
      { conclusion: "skipped", name: "Package tests (${{ matrix.shard }})" },
      job("Package tests (3/4)", [hour, 1, 40], { conclusion: "cancelled" }),
    ]),
  );
  assert.equal(result.exitCode, 0, result.output);
  assert.match(result.output, /median\s+6 min\s+8 min\s+met/u);
  assert.match(
    result.output,
    /slowest required job\s+2 min\s+10 min\s+met\s+Format, lint, typecheck, build/u,
  );
});

void test("fewer than 10 runs is an error, never a pass", () => {
  const result = target(runsOf(ten(6).slice(1)));
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /Cannot judge: 9 runs, at least 10 are needed/u);
  assert.equal(target([]).exitCode, 1);
  assert.equal(target({ runs: [] }).exitCode, 1);
});

void test("a run without job times is an error naming the run, never a pass", () => {
  const withoutEnd = runsOf(ten(6));
  withoutEnd[4] = ciRun(4, 6, {
    extra: [job("Package tests (1/4)", [4, 1, 2], { completedAt: undefined })],
  });
  const withoutStart = runsOf(ten(6));
  withoutStart[2] = ciRun(2, 6, {
    extra: [job("Package tests (2/4)", [2, 1, 2], { startedAt: "not a time" })],
  });
  const withoutJobs = runsOf(ten(6));
  withoutJobs[6] = { ...ciRun(6, 6), jobs: [] };
  const withoutRunTimes = runsOf(ten(6));
  withoutRunTimes[0] = { jobs: ciRun(0, 6).jobs };
  [withoutEnd, withoutStart, withoutJobs, withoutRunTimes].forEach(
    (runs, index) => {
      const result = target(runs);
      assert.equal(result.exitCode, 1, String(index));
      assert.match(result.output, /Cannot judge: run \d needs/u, String(index));
    },
  );
});

void test("a job the needs graph cannot place is an error naming the run and job, never a pass", () => {
  const unknown = runsOf(ten(6));
  unknown[5] = ciRun(5, 6, { extra: [job("Renamed tests", [5, 1, 2])] });
  const result = target(unknown);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.output,
    /Cannot judge: run 6 has job "Renamed tests", which the needs graph of .* does not name/u,
  );
  const twice = file(
    "twice.yml",
    "jobs:\n  a:\n    name: Metrics\n  b:\n    name: Metrics\n",
  );
  assert.match(
    target(runsOf(ten(6)), twice).output,
    /Cannot judge: run 1 has job "Decide which jobs run"/u,
  );
  const ambiguous = file(
    "ambiguous.yml",
    `${workflow}  again:\n    name: Metrics\n`,
  );
  assert.match(
    target(runsOf(ten(6)), ambiguous).output,
    /has job "Metrics", which the needs graph of .* names as metrics and again/u,
  );
});

void test("a needs graph with a cycle, an unknown need or no jobs is an error, never a pass", () => {
  [
    ["jobs:\n  a:\n    needs: b\n  b:\n    needs: a\n", /form a cycle/u],
    ["jobs:\n  a:\n    needs: missing\n", /needs missing, which is not a job/u],
    ["on: push\n", /has no jobs/u],
  ].forEach(([text, message]) => {
    const result = target(
      runsOf(ten(6)).map(() => ({
        createdAt: at(0, 0),
        jobs: [job("a", [0, 0, 1]), job("b", [0, 1, 2])],
        updatedAt: at(0, 2),
      })),
      file("graph.yml", text),
    );
    assert.equal(result.exitCode, 1, String(text));
    assert.match(result.output, /** @type {RegExp} */ (message));
  });
});

// The jobs between scope and result in a pull request run of ci.yml.
const gates = [
  "Format and static checks",
  "Lint (node)",
  "Lint (other packages)",
  "Typecheck and build",
  "Growth, secrets, file size and subject",
  "Secrets in the commits of the change",
  "Package tests (tooling)",
  "Package tests (packages)",
  ...["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(
    (shard) => `Package tests (node ${shard}/9)`,
  ),
  "Release tarballs hold no test switch",
  "Package tests (web)",
  "Linux process host (hardened, sanitizers, lifecycle)",
  "Metrics",
];

void test("by default the needs graph is the checkout's ci.yml, and it places every pull request job", () => {
  const runs = Array.from({ length: 10 }, (_, hour) => ({
    createdAt: at(hour, 0),
    jobs: [
      job("Decide which jobs run", [hour, 0, 1]),
      ...gates.map((name) => job(name, [hour, 1, 4])),
      job("CI result", [hour, 4, 5]),
      { conclusion: "skipped", name: "macOS process host" },
    ],
    updatedAt: at(hour, 5),
  }));
  const result = run(["target", "--runs", file("runs.json", runs)]);
  assert.equal(result.exitCode, 0, result.output);
  assert.match(
    result.output,
    /needs graph of \.github\/workflows\/ci\.yml in the checkout/u,
  );
  assert.match(result.output, /median\s+5 min\s+8 min\s+met/u);
});

void test("target fails closed on a missing, unreadable or unset input", () => {
  const unreadable = file("unreadable.json", "{");
  const runs = file("runs.json", runsOf(ten(6)));
  [
    ["target"],
    ["target", "--runs", join(directory, "absent.json")],
    ["target", "--runs", unreadable],
    ["target", "--runs", runs, "--workflow", join(directory, "absent.yml")],
    ["target", "--runs", runs, "--workflow", file("bad.yml", "jobs: [")],
  ].forEach((argv) => {
    const result = run(argv);
    assert.equal(result.exitCode, 1, argv.join(" "));
    assert.notEqual(result.output, "");
  });
});
