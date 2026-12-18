import assert from "node:assert/strict";
import test from "node:test";

import { mergeShards, planMatrix, planShards } from "./canary-shards.mjs";
import { coverageOf, summaryOf } from "./canary-verify.mjs";

/**
 * @typedef {import("./kpi-result.mjs").KpiResult} KpiResult
 * @typedef {import("./canary-verify.mjs").StoryRun} StoryRun
 * @typedef {import("./canary-verify.mjs").Coverage} Coverage
 * @typedef {import("./kpi-result.mjs").Product} Product
 */

const SCRIPTS = "c".repeat(40);
const STARTED = "2026-12-18T00:00:00.000Z";

/** @type {Product} */
const PRODUCT = {
  commit: "a".repeat(40),
  from: "0.1.0-canary.7",
  versions: { cli: "0.1.0-canary.7", node: "0.1.0-canary.7" },
};

const ENVIRONMENT = {
  cores: 4,
  cpu: "cpu",
  kernel: "Linux",
  load1: [1],
  memoryBytes: 1,
  node: "v24",
  os: "Linux",
};

/** @type {KpiResult["series"]} */
const SERIES = [
  {
    name: "first-answer",
    p50: 4000,
    p95: 4000,
    samples: [4000],
    unit: "ms",
  },
];

/** @param {string} story @param {Partial<KpiResult>} [fields] @returns {KpiResult} */
const result = (story, fields = {}) => ({
  budgets: [
    {
      limit: 90_000,
      name: "wallSeconds",
      series: "first-answer",
      statistic: "p95",
      story,
      value: 4000,
      within: true,
    },
  ],
  busyHost: false,
  command: `node scripts/benchmarks/measure.mjs ${story}`,
  commit: "b".repeat(40),
  environment: ENVIRONMENT,
  executor: "stand-in",
  kpi: story,
  measuredAt: "2026-12-18T00:01:00.000Z",
  notes: [],
  product: PRODUCT,
  runs: 1,
  schema: "maia.bench.kpi/v1",
  series: SERIES,
  story,
  warmup: 0,
  ...fields,
});

/** A run with a result. @param {string} id @param {Partial<StoryRun>} [fields] @param {Partial<KpiResult>} [kpi] @returns {StoryRun} */
const measured = (id, fields = {}, kpi = {}) => {
  const outcome = result(id, kpi);
  return {
    budgets: outcome.budgets,
    changed: [],
    id,
    result: outcome,
    seconds: 12.4,
    settings: [],
    tags: ["sessions"],
    title: `The ${id} story`,
    verdict: "pass",
    ...fields,
  };
};

/** Every outcome a summary shows: a pass, a missed budget, a block, a setting, a busy host, and a changed provider configuration, which ends an unsharded run. */
const RUNS = [
  measured("start-and-send"),
  measured(
    "steer",
    { reason: "over budget: wallSeconds", seconds: 61, verdict: "fail" },
    {
      budgets: [
        {
          limit: 1000,
          name: "wallSeconds",
          series: "first-answer",
          statistic: "p95",
          story: "steer",
          value: 4000,
          within: false,
        },
      ],
    },
  ),
  /** @type {StoryRun} */ ({
    budgets: [],
    changed: [],
    id: "fork",
    reason: "the Node did not start",
    seconds: 3,
    settings: [],
    tags: ["sessions", "git"],
    title: "The fork story",
    verdict: "blocked",
  }),
  measured("sandbox", { settings: ["sandbox: on"], tags: ["security"] }),
  measured(
    "secrets",
    { seconds: 101.5, tags: ["security"] },
    { busyHost: true },
  ),
  measured("first-run", {
    changed: ["codex/config.toml"],
    reason:
      "a coding agent's configuration changed under the real home: codex/config.toml",
    verdict: "fail",
  }),
];
const REQUESTED = RUNS.map(({ id }) => id);
const CATALOGUE = [
  ...RUNS.map(({ id, tags }) => ({ id, tags })),
  { id: "team-roles", tags: ["teams"] },
];
const WEIGHTS = {
  ["first-run"]: 12,
  fork: 3,
  sandbox: 12,
  secrets: 101,
  steer: 61,
};

/** The file name a run's result gets. @param {StoryRun} run */
const fileOf = ({ id }) => `${id}-2026-12-18T000100.000Z.json`;

/** One job's output, as the merge reads it back from disk. @param {ReadonlyArray<StoryRun>} runs @param {Partial<Coverage>} [fields] */
const shardOf = (runs, fields = {}) => {
  const withResult = runs.filter(({ result: kpi }) => kpi !== undefined);
  const coverage = coverageOf({
    files: new Map(withResult.map((run) => [run.id, fileOf(run)])),
    product: PRODUCT,
    runs,
    scripts: SCRIPTS,
    startedAt: STARTED,
    stories: CATALOGUE,
  });
  return {
    coverage: /** @type {Coverage} */ (
      JSON.parse(JSON.stringify({ ...coverage, ...fields }))
    ),
    results: new Map(
      withResult.map((run) => [
        fileOf(run),
        JSON.parse(JSON.stringify(run.result)),
      ]),
    ),
  };
};

/** @param {string} id */
const describe = (id) => ({ tags: [], title: `The ${id} story` });
const context = {
  describe,
  requested: REQUESTED,
  scripts: SCRIPTS,
  stories: CATALOGUE,
};

/** The runs of each planned shard. */
const split = () =>
  planShards(REQUESTED, WEIGHTS, 3).map((ids) =>
    RUNS.filter(({ id }) => ids.includes(id)),
  );

void test("three shards merge into the unsharded run's summary, byte for byte, and its coverage", () => {
  const whole = shardOf(RUNS).coverage;
  const merged = mergeShards(
    split().map((runs) => shardOf(runs)),
    context,
  );
  assert.equal(merged.summary, summaryOf(whole, RUNS));
  assert.equal(
    `${JSON.stringify(merged.coverage, undefined, 2)}\n`,
    `${JSON.stringify(whole, undefined, 2)}\n`,
  );
  [
    "## Canary verification: 0.1.0-canary.7",
    "built from commit `aaaaaaaaaaaa`; the stories and runner ran from commit `cccccccccccc`",
    "6 of 7 catalogue stories ran",
    "| fork | blocked | the Node did not start | default | 3 s |",
    "| sandbox | pass | wallSeconds p95 4.0 s of 90.0 s | 1 | 12 s |",
    "The host was busy.",
    "A coding agent's configuration under the real home changed during the run, so the run stopped.",
  ].forEach((line) => {
    assert.ok(merged.summary.includes(line), line);
  });
});

void test("a merge refuses shards that installed different builds, naming both", () => {
  const [first, second] = split();
  const other = {
    ...PRODUCT,
    versions: { cli: "0.1.0-canary.8", node: "0.1.0-canary.8" },
  };
  assert.throws(
    () =>
      mergeShards(
        [shardOf(first ?? []), shardOf(second ?? [], { product: other })],
        context,
      ),
    /0\.1\.0-canary\.7.*0\.1\.0-canary\.8/u,
  );
});

void test("a merge refuses shards that ran different script commits, and a merge from a third, naming both", () => {
  const [first, second] = split();
  assert.throws(
    () =>
      mergeShards(
        [
          shardOf(first ?? []),
          shardOf(second ?? [], { scripts: "d".repeat(40) }),
        ],
        context,
      ),
    new RegExp(`${SCRIPTS}.*${"d".repeat(40)}`, "u"),
  );
  assert.throws(
    () => mergeShards([shardOf(RUNS)], { ...context, scripts: "e".repeat(40) }),
    new RegExp(`${"e".repeat(40)}.*${SCRIPTS}`, "u"),
  );
});

void test("a merge refuses a story two shards ran, one nobody asked for, and no shard at all", () => {
  assert.throws(
    () => mergeShards([shardOf(RUNS), shardOf(RUNS.slice(0, 1))], context),
    /start-and-send/u,
  );
  assert.throws(
    () =>
      mergeShards([shardOf(RUNS)], {
        ...context,
        requested: REQUESTED.slice(1),
      }),
    /start-and-send/u,
  );
  assert.throws(() => mergeShards([], context), /no shard/iu);
});

void test("a story whose shard wrote nothing counts as blocked, so the run fails and the counts keep it", () => {
  const [first] = split();
  const merged = mergeShards([shardOf(first ?? [])], context);
  const missing = REQUESTED.filter(
    (id) => !(first ?? []).some((run) => run.id === id),
  );
  assert.ok(missing.length > 0);
  assert.equal(merged.coverage.counts.run, REQUESTED.length);
  missing.forEach((id) => {
    const story = merged.coverage.stories.find((entry) => entry.id === id);
    assert.equal(story?.verdict, "blocked");
    assert.equal(story?.reason, "its shard wrote no result");
  });
});

void test("the plan gives every story exactly one shard, keeps the requested order and drops an empty shard", () => {
  const shards = planShards(REQUESTED, WEIGHTS, 3);
  assert.deepEqual(shards.flat().toSorted(), REQUESTED.toSorted());
  shards.forEach((ids) => {
    assert.deepEqual(
      ids,
      REQUESTED.filter((id) => ids.includes(id)),
    );
  });
  assert.deepEqual(planShards(REQUESTED, WEIGHTS, 3), shards);
  assert.deepEqual(planMatrix(["fork", "steer"], WEIGHTS, 3), [
    { shard: "1/2", stories: "steer" },
    { shard: "2/2", stories: "fork" },
  ]);
});
