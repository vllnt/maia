import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import {
  cliStartSamples,
  eventPruneSamples,
  jsonLines,
  observationEvidenceSamples,
  piWorkerStartSamples,
  pruneRunProblem,
  startupEvidenceSamples,
  typecheckSamples,
} from "./runtime.mjs";

/** @param {import("node:test").TestContext} context */
const createRoot = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-runtime-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  return root;
};

void test("reads the JSON lines a benchmark prints between other output", () => {
  const output = [
    " RUN  v4.1.10 /repo/services/node",
    '{"budgetMs":10,"cycles":1000,"p50Ms":0.9,"p95Ms":1.5}',
    "  {not json}",
    "[1,2]",
    ' {"measure":"hold_admission_rejection","p95Ms":1.1} ',
    " Test Files  1 passed (1)",
  ].join("\n");
  assert.deepEqual(jsonLines(output), [
    { budgetMs: 10, cycles: 1000, p50Ms: 0.9, p95Ms: 1.5 },
    { measure: "hold_admission_rejection", p95Ms: 1.1 },
  ]);
});

void test("times the built CLI with a throwaway home, or says how to build it", (context) => {
  const root = createRoot(context);
  const missing = cliStartSamples({ home: root, root });
  assert.ok(missing.every((sample) => "status" in sample));
  const cli = join(root, "apps/cli/dist/bin/maia.mjs");
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(
    cli,
    'if (process.argv[2] === "help") process.exit(process.env.MAIA_HOME === "/fixture-home" ? 0 : 3);\nconsole.log("0.0.0");\n',
  );
  const samples = cliStartSamples({ home: "/fixture-home", root });
  assert.deepEqual(
    samples.map((sample) => [sample.metric, "value" in sample]),
    [
      ["cli.start.version.ms", true],
      ["cli.start.help.ms", true],
    ],
  );
  samples.forEach((sample) => {
    assert.ok("value" in sample && sample.value > 0);
  });
});

void test("times a Pi worker start from the Node package script, or says how to build it", (context) => {
  const root = createRoot(context);
  const [missing] = piWorkerStartSamples({ home: root, root });
  assert.ok(missing && "status" in missing);
  const worker = join(root, "packages/agent/dist/managed-worker/main.js");
  mkdirSync(dirname(worker), { recursive: true });
  writeFileSync(worker, "");
  mkdirSync(join(root, "services/node"), { recursive: true });
  writeFileSync(
    join(root, "services/node/package.json"),
    JSON.stringify({
      scripts: {
        ["benchmark:pi-worker-start"]:
          "node -e \"console.log(JSON.stringify({ metric: 'agent.worker.cold_start.ms', value: process.env.MAIA_HOME === '/fixture-home' ? 245 : 0 }))\"",
      },
    }),
  );
  assert.deepEqual(piWorkerStartSamples({ home: "/fixture-home", root }), [
    { metric: "agent.worker.cold_start.ms", value: 245 },
  ]);
});

/** @param {number} p95Ms */
const summary = (p95Ms) => ({ p50Ms: 1, p95Ms });

const evidence = {
  measurements: {
    authenticatedReadiness: summary(120),
    bootstrap: summary(90),
    cliStatus: summary(70),
    sdkStatus: summary(8),
    startupPhases: [
      { phase: "profile_paths", summary: summary(1) },
      { phase: "database", summary: summary(30) },
    ],
  },
};

void test("maps startup-budget evidence to the Node startup metrics", () => {
  assert.deepEqual(startupEvidenceSamples(evidence, "unused"), [
    { metric: "node.start.bootstrap.p95.ms", value: 90 },
    { metric: "node.start.readiness.p95.ms", value: 120 },
    { metric: "node.start.database.p95.ms", value: 30 },
    { metric: "node.request.status.p95.ms", value: 8 },
    { metric: "node.request.cli_status.p95.ms", value: 70 },
  ]);
  const none = startupEvidenceSamples({}, "the budget failed first");
  assert.equal(none.length, 5);
  assert.ok(
    none.every(
      (sample) =>
        "reason" in sample && sample.reason === "the budget failed first",
    ),
  );
});

/** @param {number} one @param {number} hundred */
const attachLines = (one, hundred) => ({
  hundred: summary(hundred),
  one: summary(one),
});

const observationEvidence = {
  catchUp: { catchUp: { cpuMedianMs: 110 } },
  claude: attachLines(36, 61),
  direct: attachLines(35, 79),
  idle: { idle: { cpuPercent: 0.4 } },
  latency: { latency: summary(4.7) },
  stalled: { stalled: summary(54) },
};

void test("maps S12a and S12b evidence to the observation metrics", () => {
  assert.deepEqual(observationEvidenceSamples(observationEvidence, "unused"), [
    { metric: "observation.commit_to_subscriber.p95.ms", value: 4.7 },
    { metric: "observation.idle_cpu.percent", value: 0.4 },
    { metric: "observation.attach.line.p95.ms", value: 79 },
    { metric: "observation.attach.catch_up.cpu.ms", value: 110 },
    { metric: "observation.attach.stalled_neighbor.p95.ms", value: 54 },
  ]);
});

void test("leaves an observation metric unavailable when its evidence is missing", () => {
  // One missing harness run leaves the line metric unavailable, not partial.
  const partial = observationEvidenceSamples(
    { ...observationEvidence, claude: {} },
    "the claude run failed",
  );
  assert.deepEqual(partial[2], {
    metric: "observation.attach.line.p95.ms",
    reason: "the claude run failed",
    status: "unavailable",
  });
  const none = observationEvidenceSamples(
    { catchUp: {}, claude: {}, direct: {}, idle: {}, latency: {}, stalled: {} },
    "no evidence",
  );
  assert.equal(none.length, 5);
  assert.ok(none.every((sample) => "reason" in sample));
});

/**
 * A Turborepo run summary task that ran from 1 s to 4.5 s.
 * @param {string} name @param {string} status @param {number} exitCode
 */
const task = (name, status, exitCode) => ({
  cache: { status },
  execution: { endTime: 4500, exitCode, startTime: 1000 },
  package: name,
  task: "typecheck",
});

void test("reads typecheck seconds per package from a Turborepo run summary", () => {
  assert.deepEqual(
    typecheckSamples({
      tasks: [
        task("@maiaos/sdk", "MISS", 0),
        task("@maiaos/cli", "HIT", 0),
        task("@maiaos/node", "MISS", 1),
        { ...task("@maiaos/agent", "MISS", 0), task: "build" },
      ],
    }),
    [{ metric: "dx.typecheck.s", subject: "@maiaos/sdk", value: 3.5 }],
  );
  assert.deepEqual(typecheckSamples({}), []);
});

const pruneSwitch = "MAIA_NODE_RUN_PRUNE_METRICS";

void test("leaves the pruner benchmark unavailable until a run opts in", (context) => {
  const previous = process.env[pruneSwitch];
  process.env[pruneSwitch] = "";
  context.after(() => {
    if (previous !== undefined) process.env[pruneSwitch] = previous;
  });
  const samples = eventPruneSamples({
    home: "/fixture-home",
    root: "/fixture",
  });
  assert.equal(samples.length, 9);
  assert.ok(
    samples.every(
      (sample) =>
        sample.metric.startsWith("events.prune.") &&
        "status" in sample &&
        sample.status === "unavailable" &&
        JSON.stringify(sample).includes("MAIA_NODE_RUN_PRUNE_METRICS=1"),
    ),
  );
});

/** @param {{ failures?: number, overlap?: boolean, pin?: boolean, release?: boolean }} [change] */
const runProblem = ({
  failures = 0,
  overlap = true,
  pin = true,
  release = true,
} = {}) =>
  pruneRunProblem({
    contested: { appends: { failures, sufficientOverlap: true } },
    pinned: {
      appends: { failures: 0, sufficientOverlap: overlap },
      pinProven: pin,
      releaseCleared: release,
    },
  });

void test("accepts a pruner benchmark line that proved overlap, the pin and the release", () => {
  assert.equal(runProblem(), undefined);
});

void test("rejects a pruner benchmark line that cannot back the claims", () => {
  assert.match(pruneRunProblem(void 0) ?? "", /no line/);
  assert.match(pruneRunProblem({}) ?? "", /overlapped too few/);
  assert.match(runProblem({ overlap: false }) ?? "", /overlapped too few/);
  assert.match(runProblem({ failures: 1 }) ?? "", /append failed/);
  assert.match(runProblem({ pin: false }) ?? "", /did not hold/);
  assert.match(runProblem({ release: false }) ?? "", /never cleared/);
});
