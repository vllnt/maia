import assert from "node:assert/strict";
import test from "node:test";

import {
  CANARY_PLAN,
  capabilitiesOf,
  coverageOf,
  outcomeOf,
  parseVerifyArguments,
  storyArguments,
  storyOutcome,
  summaryOf,
} from "./canary-verify.mjs";
import { KPIS, parseArguments } from "./measure.mjs";

/**
 * @typedef {import("./kpi-result.mjs").KpiResult} KpiResult
 * @typedef {import("./canary-verify.mjs").StoryRun} StoryRun
 */

const PRODUCT = {
  commit: "a".repeat(40),
  from: "canary",
  versions: { cli: "0.1.0-canary.7", node: "0.1.0-canary.7" },
};

/** @type {KpiResult} */
const RESULT = {
  budgets: [
    {
      limit: 90_000,
      name: "wallSeconds",
      series: "first-answer",
      statistic: "p95",
      story: "start-and-send",
      value: 4000,
      within: true,
    },
  ],
  busyHost: false,
  command: "node scripts/benchmarks/measure.mjs start-and-send",
  commit: "b".repeat(40),
  environment: {
    cores: 4,
    cpu: "cpu",
    kernel: "Linux",
    load1: [1],
    memoryBytes: 1,
    node: "v24",
    os: "Linux",
  },
  executor: "stand-in",
  kpi: "start-and-send",
  measuredAt: "2026-12-15T00:00:00.000Z",
  notes: [],
  product: PRODUCT,
  runs: 1,
  schema: "maia.bench.kpi/v1",
  series: [
    {
      name: "first-answer",
      p50: 4000,
      p95: 4000,
      samples: [4000],
      unit: "ms",
    },
  ],
  story: "start-and-send",
  warmup: 0,
};

/** @param {Partial<KpiResult>} [fields] @returns {KpiResult} */
const result = (fields = {}) => ({ ...RESULT, ...fields });

/** @param {Partial<StoryRun>} fields @returns {StoryRun} */
const storyRun = (fields) => ({
  budgets: [],
  changed: [],
  id: "start-and-send",
  seconds: 12,
  tags: ["sessions"],
  title: "Start and send",
  verdict: "pass",
  ...fields,
});

void test("every canary story is a KPI whose arguments parse, with the exact version as --from", () => {
  Object.keys(CANARY_PLAN).forEach((id) => {
    assert.ok(KPIS[id] !== undefined, id);
    const argv = storyArguments(id, "0.1.0-canary.7");
    const parsed = parseArguments(argv);
    assert.equal(parsed.id, id);
    assert.equal(parsed.options.from, "0.1.0-canary.7");
  });
  assert.deepEqual(storyArguments("steer", "1.0.0", "2"), [
    "steer",
    "--warmup",
    "1",
    "--runs",
    "2",
    "--from",
    "1.0.0",
  ]);
});

void test("the default run proves at least the five hosted stories", () => {
  const options = parseVerifyArguments([]);
  assert.equal(options.from, "canary");
  assert.equal(options.out, undefined);
  [
    "first-run",
    "start-and-send",
    "steer",
    "resume-after-restart",
    "resume-after-kill",
  ].forEach((id) => {
    assert.ok(options.stories.includes(id), id);
  });
});

void test("the run takes its stories, version and output folder, and refuses others", () => {
  assert.deepEqual(
    parseVerifyArguments([
      "--from",
      "0.1.0-canary.7",
      "--stories",
      "steer,start-and-send",
      "--runs",
      "2",
      "--out",
      "/x",
    ]),
    {
      from: "0.1.0-canary.7",
      out: "/x",
      runs: "2",
      stories: ["steer", "start-and-send"],
    },
  );
});

void test("the run refuses a story without a KPI, the install story, a flag without its value and an unknown argument", () => {
  assert.throws(
    () => parseVerifyArguments(["--stories", "nothing"]),
    /no canary story 'nothing'/u,
  );
  assert.throws(
    () => parseVerifyArguments(["--stories", "install"]),
    /no canary story 'install'/u,
  );
  assert.throws(
    () => parseVerifyArguments(["--from"]),
    /--from needs a value/u,
  );
  assert.throws(() => parseVerifyArguments(["steer"]), /unknown argument/u);
  assert.throws(
    () => parseVerifyArguments(["--from", "file:../x.tgz"]),
    /--from takes an npm dist-tag or version/u,
  );
});

void test("a story passes within its budgets, fails over one and is blocked without a verdict", () => {
  assert.deepEqual(outcomeOf(result()), { verdict: "pass" });
  const [within] = result().budgets;
  assert.ok(within !== undefined);
  assert.deepEqual(
    outcomeOf(result({ budgets: [{ ...within, within: false }] })),
    { reason: "over budget: wallSeconds", verdict: "fail" },
  );
  assert.deepEqual(outcomeOf(result({ blocked: "the Node exited" })), {
    reason: "the Node exited",
    verdict: "blocked",
  });
  assert.equal(outcomeOf(result({ budgets: [] })).verdict, "blocked");
});

void test("a changed provider configuration fails a story that passed, and a KPI that threw blocks it", () => {
  assert.deepEqual(storyOutcome([".codex/config.toml"], result(), ""), {
    reason:
      "a coding agent's configuration changed under the real home: .codex/config.toml",
    verdict: "fail",
  });
  assert.deepEqual(storyOutcome([], undefined, "no build"), {
    reason: "no build",
    verdict: "blocked",
  });
});

void test("a capability is proven only when every story with its tag passed", () => {
  assert.deepEqual(
    capabilitiesOf([
      { tags: ["sessions"], verdict: "pass" },
      { tags: ["sessions", "control"], verdict: "fail" },
      { tags: ["resilience"], verdict: "pass" },
    ]),
    { proven: ["resilience"], unproven: ["control", "sessions"] },
  );
});

const RUNS = [
  storyRun({ budgets: RESULT.budgets, result: RESULT }),
  storyRun({
    id: "steer",
    reason: "the Node exited",
    tags: ["sessions", "control"],
    title: "Steer",
    verdict: "blocked",
  }),
];

void test("the coverage counts stories passed over total and names each result file", () => {
  const coverage = coverageOf({
    files: new Map([["start-and-send", "start-and-send-x.json"]]),
    product: PRODUCT,
    runs: RUNS,
    startedAt: "2026-12-15T00:00:00.000Z",
  });
  assert.equal(coverage.schema, "maia.bench.coverage/v1");
  assert.equal(coverage.passed, 1);
  assert.equal(coverage.total, 2);
  assert.equal(coverage.providerConfig, "unchanged");
  assert.equal(coverage.stories[0]?.result, "start-and-send-x.json");
  assert.equal(coverage.stories[1]?.result, undefined);
  assert.deepEqual(coverage.capabilities, {
    proven: [],
    unproven: ["control", "sessions"],
  });
});

void test("the summary tables each story's verdict against its budget and its time", () => {
  const coverage = coverageOf({
    files: new Map(),
    product: PRODUCT,
    runs: RUNS,
    startedAt: "2026-12-15T00:00:00.000Z",
  });
  const summary = summaryOf(coverage, RUNS);
  assert.match(summary, /0\.1\.0-canary\.7/u);
  assert.match(summary, /1 of 2 stories passed/u);
  assert.match(
    summary,
    /\| start-and-send \| pass \| wallSeconds p95 4\.0 s of 90\.0 s \| 12 s \|/u,
  );
  assert.match(summary, /\| steer \| blocked \| the Node exited \| 12 s \|/u);
});

void test("the coverage and the summary say when a provider configuration changed", () => {
  const changed = coverageOf({
    files: new Map(),
    product: PRODUCT,
    runs: [storyRun({ changed: [".codex/auth.json"], verdict: "fail" })],
    startedAt: "2026-12-15T00:00:00.000Z",
  });
  assert.equal(changed.providerConfig, "changed");
  assert.match(summaryOf(changed, []), /configuration under the real home/u);
});
