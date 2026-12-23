import assert from "node:assert/strict";
import test from "node:test";

import {
  CANARY_PLAN,
  capabilitiesOf,
  catalogue,
  countsOf,
  coverageOf,
  outcomeOf,
  parseVerifyArguments,
  storyArguments,
  storyOutcome,
  summaryOf,
} from "./canary-verify.mjs";
import { judgedSamples, KPIS, parseArguments, STORY_KPIS } from "./measure.mjs";
import { StoryFailure } from "./onboarding-drive.mjs";
import {
  recordVerifierRun,
  verifying,
  verifyingStory,
} from "./verified-story.mjs";

/**
 * @typedef {import("./kpi-result.mjs").KpiResult} KpiResult
 * @typedef {import("./canary-verify.mjs").StoryRun} StoryRun
 * @typedef {import("./measure.mjs").Measured} Measured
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
  settings: [],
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

void test("the default run proves at least the hosted stories, backup-and-restore, client-gone, restore-source-stopped, remote-node, provider-connect, sandbox, secrets, self-setup, node-reach, node-settings, session-worktrees, team-roles, fork, edit-and-check and parallel-sessions among them", () => {
  const options = parseVerifyArguments([]);
  assert.equal(options.from, "canary");
  assert.equal(options.out, undefined);
  [
    "backup-and-restore",
    "client-gone",
    "edit-and-check",
    "first-run",
    "fork",
    "node-reach",
    "node-settings",
    "parallel-sessions",
    "provider-connect",
    "remote-node",
    "restore-source-stopped",
    "sandbox",
    "secrets",
    "self-setup",
    "session-worktrees",
    "start-and-send",
    "steer",
    "team-roles",
    "resume-after-restart",
    "resume-after-kill",
  ].forEach((id) => {
    assert.ok(options.stories.includes(id), id);
  });
});

void test("the default run proves each story whose KPI module names its canary arguments, with those arguments", () => {
  const planned = STORY_KPIS.filter(({ canary }) => canary !== undefined);
  assert.ok(planned.length > 0);
  const { stories } = parseVerifyArguments([]);
  planned.forEach(({ canary, id }) => {
    assert.ok(stories.includes(id), id);
    assert.deepEqual(CANARY_PLAN[id], canary, id);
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
  assert.deepEqual(
    outcomeOf(result({ budgets: [], failed: "maia node start exited 74" })),
    { reason: "maia node start exited 74", verdict: "fail" },
  );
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

const STORIES = [
  { id: "start-and-send", tags: ["sessions"] },
  { id: "steer", tags: ["sessions", "control"] },
  { id: "sub-agent", tags: ["sessions"] },
  { id: "resume-after-kill", tags: ["resilience"] },
];

void test("the catalogue holds every story file, the measured ones among them", () => {
  const ids = catalogue().map(({ id }) => id);
  Object.keys(CANARY_PLAN).forEach((id) => {
    assert.ok(ids.includes(id), id);
  });
  assert.ok(ids.length > Object.keys(KPIS).length);
});

void test("the counts take the whole catalogue as total, and a pass with a setting is not one on defaults", () => {
  const runs = [
    storyRun({}),
    storyRun({ id: "steer", settings: ["host authority"] }),
    storyRun({ id: "resume-after-kill", verdict: "fail" }),
  ];
  assert.deepEqual(countsOf(STORIES, runs), {
    measurable: 3,
    passed: 2,
    proven: 1,
    run: 3,
    total: 4,
  });
});

/**
 * A tag's counts: catalogue stories, with a KPI, ran, passed, on defaults.
 * @param {string} tag @param {ReadonlyArray<number>} counts
 */
const counted = (tag, [total, measurable, run, passed, onDefaults]) => ({
  measurable,
  passed,
  proven: onDefaults,
  run,
  tag,
  total,
});

void test("each tag counts its own catalogue stories", () => {
  const runs = [
    storyRun({}),
    storyRun({ id: "steer", settings: ["host authority"] }),
    storyRun({ id: "resume-after-kill", verdict: "fail" }),
  ];
  assert.deepEqual(capabilitiesOf(STORIES, runs), [
    counted("control", [1, 1, 1, 1, 0]),
    counted("resilience", [1, 1, 1, 0, 0]),
    counted("sessions", [3, 2, 2, 2, 1]),
  ]);
});

const RUNS = [
  storyRun({ budgets: RESULT.budgets, result: RESULT }),
  storyRun({
    id: "steer",
    reason: "the Node exited",
    settings: ["the Node allows host-authority Sessions"],
    tags: ["sessions", "control"],
    title: "Steer",
    verdict: "blocked",
  }),
];

/** @param {ReadonlyArray<import("./canary-verify.mjs").StoryRun>} runs */
const coverage = (runs) =>
  coverageOf({
    files: new Map([["start-and-send", "start-and-send-x.json"]]),
    product: PRODUCT,
    runs,
    scripts: `${"c".repeat(40)}-dirty`,
    startedAt: "2026-12-15T00:00:00.000Z",
    stories: STORIES,
  });

void test("the coverage counts out of the catalogue and names each result file and setting", () => {
  const covered = coverage(RUNS);
  assert.equal(covered.schema, "maia.bench.coverage/v1");
  assert.deepEqual(covered.counts, {
    measurable: 3,
    passed: 1,
    proven: 1,
    run: 2,
    total: 4,
  });
  assert.equal(covered.providerConfig, "unchanged");
  assert.equal(covered.scripts, `${"c".repeat(40)}-dirty`);
  assert.equal(covered.stories[0]?.result, "start-and-send-x.json");
  assert.equal(covered.stories[1]?.result, undefined);
  assert.deepEqual(covered.stories[1]?.settings, [
    "the Node allows host-authority Sessions",
  ]);
});

void test("the summary tables each story's verdict, budget, settings and time, and the counts", () => {
  const summary = summaryOf(coverage(RUNS), RUNS);
  assert.match(summary, /0\.1\.0-canary\.7/u);
  assert.match(summary, /commit `cccccccccccc` with uncommitted changes/u);
  assert.match(
    summary,
    /2 of 4 catalogue stories ran \(3 have a KPI\); 1 proven on a default Node, 0 more passed only with a setting beyond a user's default\./u,
  );
  assert.match(
    summary,
    /\| start-and-send \| pass \| wallSeconds p95 4\.0 s of 90\.0 s \| default \| 12 s \|/u,
  );
  assert.match(
    summary,
    /\| steer \| blocked \| the Node exited \| 1 \| 12 s \|/u,
  );
  assert.match(summary, /- the Node allows host-authority Sessions \(steer\)/u);
  assert.match(summary, /\| sessions \| 3 \| 2 \| 1 \| 0 \|/u);
  assert.match(summary, /No story ran for: resilience\./u);
});

void test("the coverage and the summary say when a provider configuration changed", () => {
  const changed = coverage([
    storyRun({ changed: [".codex/auth.json"], verdict: "fail" }),
  ]);
  assert.equal(changed.providerConfig, "changed");
  assert.match(summaryOf(changed, []), /configuration under the real home/u);
});

void test("every story a canary proves by default runs its own verifier, so none counts as proof on the runner's word alone", () => {
  const unchecked = Object.keys(CANARY_PLAN).filter(
    (id) => verifyingStory(KPIS[id]?.measure) !== id,
  );
  assert.deepEqual(unchecked, []);
});

/** A measured run of a fake story, `patch` over it. @param {object} [patch] @returns {Measured} */
const measuredRun = (patch = {}) => ({
  executor: "fake-executor",
  loads: [],
  notes: [],
  series: [],
  settings: [],
  ...patch,
});
const { options: OPTIONS } = parseArguments(["steer"]);

void test("a measure that never runs its story's verifier fails the story, and one that does, or that blocked or failed first, keeps its own result", async () => {
  const measured = measuredRun();
  const skipped = verifying("fake-story", () => Promise.resolve(measured));
  await assert.rejects(
    skipped(OPTIONS),
    (error) =>
      error instanceof StoryFailure &&
      error.message === "the fake-story verifier never ran",
  );
  const checked = verifying("fake-story", () => {
    recordVerifierRun("fake-story");
    return Promise.resolve(measured);
  });
  assert.equal(await checked(OPTIONS), measured);
  const blocked = measuredRun({ blocked: "fake-reason" });
  assert.equal(
    await verifying("fake-story", () => Promise.resolve(blocked))(OPTIONS),
    blocked,
  );
  const failed = measuredRun({ failed: "fake-reason" });
  assert.equal(
    await verifying("fake-story", () => Promise.resolve(failed))(OPTIONS),
    failed,
  );
  const other = verifying("fake-other", () => {
    recordVerifierRun("fake-story");
    return Promise.resolve(measured);
  });
  await assert.rejects(other(OPTIONS), /the fake-other verifier never ran/u);
});

void test("a sampled story's verifier counts its last Session idle after its turn, every other Session stopped, and that Session stops after the count", async () => {
  /** @type {string[]} */
  const stopped = [];
  const seen = { stopped: /** @type {string[]} */ ([]) };
  const values = await judgedSamples({
    count: 3,
    judge: () => {
      seen.stopped = [...stopped];
      return Promise.resolve();
    },
    sample: (index) =>
      Promise.resolve({ session: `fake-s${String(index)}`, value: index }),
    stop: (session) => {
      stopped.push(session);
      return Promise.resolve();
    },
  });
  assert.deepEqual(values, [0, 1, 2]);
  assert.deepEqual(seen.stopped, ["fake-s0", "fake-s1"]);
  assert.deepEqual(stopped, ["fake-s0", "fake-s1", "fake-s2"]);
});
