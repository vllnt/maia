import assert from "node:assert/strict";
import test from "node:test";

import {
  actionStats,
  actionWeights,
  allowedWorktrees,
  classify,
  classifyExit,
  confirmedSuspects,
  excessWorktrees,
  githubRepository,
  growthFindings,
  isLabNodeCommand,
  isRising,
  leftoversOf,
  orphansOf,
  parseCommands,
  parseFaults,
  parseSoakOptions,
  percentiles,
  projectPathOf,
  recoveryAlerts,
  redactMessage,
  seededRandom,
  segmentGrowth,
  seqGaps,
  soakPrompt,
  strayProcesses,
  stuckTurns,
  turnEnding,
  weightedChoice,
  worktreeWindowMilliseconds,
} from "./soak-rules.mjs";

/** @param {number} pid @param {number} ppid */
const processRow = (pid, ppid) => ({
  cpuMilliseconds: 0,
  pid,
  ppid,
  rssBytes: 0,
  started: `start-${String(pid)}`,
});

/** @param {Partial<import("./soak-rules.mjs").ActionRecord>} fields @returns {import("./soak-rules.mjs").ActionRecord} */
const record = (fields) => ({
  action: "create",
  exit: 0,
  ms: 10,
  node: "1",
  op: "session.create",
  outcome: "ok",
  t: "2026-01-01T00:00:00.000Z",
  ...fields,
});

const defaults = {
  faults: [],
  growthSamples: 15,
  minutes: 60,
  pace: 20,
  projects: [],
  seed: 1,
  stuckMinutes: 5,
};

const everyFlag = [
  "--minutes",
  "10",
  "--pace",
  "15",
  "--faults",
  "kill@7:3,restart@4:2",
  "--project",
  "/tmp/a",
  "--project",
  "/tmp/b",
  "--out",
  "/tmp/out",
  "--seed",
  "7",
  "--stuck-minutes",
  "2",
  "--growth-samples",
  "6",
  "--max-load-per-cpu",
  "4",
];

void test("parses the soak flags with their defaults", () => {
  assert.deepEqual(parseSoakOptions([]), defaults);
  assert.deepEqual(parseSoakOptions(everyFlag), {
    faults: [
      { kind: "restart", minute: 4, node: "2" },
      { kind: "kill", minute: 7, node: "3" },
    ],
    growthSamples: 6,
    maxLoadPerCpu: 4,
    minutes: 10,
    out: "/tmp/out",
    pace: 15,
    projects: ["/tmp/a", "/tmp/b"],
    seed: 7,
    stuckMinutes: 2,
  });
});

void test("refuses soak flags out of bounds or unknown", () => {
  [
    ["--minutes", "0"],
    ["--minutes", "abc"],
    ["--pace", "0.5"],
    ["--growth-samples", "2"],
    ["--growth-samples", "4.5"],
    ["--seed", "-1"],
    ["--stuck-minutes", "121"],
    ["--max-load-per-cpu", "-1"],
    ["--max-load-per-cpu", "0"],
    ["--turns", "3"],
    ["extra"],
  ].forEach((arguments_) => {
    assert.throws(() => parseSoakOptions(arguments_), Error, arguments_[0]);
  });
});

void test("parses faults in time order and refuses one outside the run", () => {
  assert.deepEqual(parseFaults("update@30, restart@4.5:1 ,kill@7:4", 60), [
    { kind: "restart", minute: 4.5, node: "1" },
    { kind: "kill", minute: 7, node: "4" },
    { kind: "update", minute: 30 },
  ]);
  ["restart@4", "kill@7:5", "stop@3:1", "update@3:1", ""].forEach((value) => {
    assert.throws(() => parseFaults(value, 60), /--faults takes/u, value);
  });
  ["restart@0:1", "kill@10:2", "update@11"].forEach((value) => {
    assert.throws(() => parseFaults(value, 10), RangeError, value);
  });
});

/** @param {number} seed */
const draw = (seed) => {
  const random = seededRandom(seed);
  return Array.from({ length: 20 }, () => random());
};

/** @param {number} seed */
const pickActions = (seed) => {
  const random = seededRandom(seed);
  const entries = Object.entries(actionWeights).map(
    ([name, weight]) => /** @type {const} */ ([name, weight]),
  );
  return Array.from({ length: 50 }, () => weightedChoice(random, entries));
};

void test("a seed replays the same numbers and the same choices", () => {
  assert.deepEqual(draw(42), draw(42));
  assert.notDeepEqual(draw(42), draw(43));
  draw(9).forEach((value) => {
    assert.ok(value >= 0 && value < 1);
  });
  assert.deepEqual(pickActions(5), pickActions(5));
});

/** @type {ReadonlyArray<readonly [string, number]>} */
const weights = [
  ["a", 1],
  ["none", 0],
  ["b", 3],
];

void test("a weighted choice maps the draw onto the weights and skips what has none", () => {
  [
    [0, "a"],
    [0.24, "a"],
    [0.25, "b"],
    [0.999, "b"],
  ].forEach(([draw_, expected]) => {
    assert.equal(
      weightedChoice(() => Number(draw_), weights),
      expected,
    );
  });
  assert.equal(
    weightedChoice(() => 0.5, [["none", 0]]),
    undefined,
  );
});

void test("seeded weighted choices come up in proportion to their weights", () => {
  const random = seededRandom(3);
  const picks = Array.from({ length: 4000 }, () =>
    weightedChoice(random, weights),
  );
  assert.equal(picks.includes("none"), false);
  const share = picks.filter((name) => name === "b").length / 4000;
  assert.ok(share > 0.7 && share < 0.8, String(share));
});

void test("percentiles take the nearest rank", () => {
  assert.deepEqual(percentiles([]), { count: 0 });
  assert.deepEqual(percentiles([5]), { count: 1, p50: 5, p95: 5 });
  const hundred = Array.from({ length: 100 }, (_, index) => 100 - index);
  assert.deepEqual(percentiles(hundred), { count: 100, p50: 50, p95: 95 });
});

void test("classifies a call as ok, refusal, failure or planned fault", () => {
  assert.equal(classify({ exit: 0 }), "ok");
  [
    "saturated",
    "storage_conflict",
    "resource_not_found",
    "turn_not_queued",
  ].forEach((code) => {
    assert.equal(classify({ code, exit: 1 }), "refusal", code);
  });
  assert.equal(classify({ exit: 1 }), "failure");
  [
    "cli_timeout",
    "internal_error",
    "invalid_argument",
    "configuration_invalid",
    "a_new_code",
  ].forEach((code) => {
    assert.equal(classify({ code, exit: 1 }), "failure", code);
  });
  assert.equal(
    classify({ code: "node_unavailable", exit: 1, planned: true }),
    "fault",
  );
});

void test("an error message keeps no home folder and at most 200 characters", () => {
  assert.equal(
    redactMessage("Cannot read /home/someone/work/app.", "/home/someone"),
    "Cannot read $HOME/work/app.",
  );
  assert.equal(redactMessage("x".repeat(300), "/home/someone").length, 200);
  assert.equal(redactMessage("No home here.", ""), "No home here.");
});

void test("action statistics separate refusals from failures by code", () => {
  const stats = actionStats([
    record({ ms: 30 }),
    record({ ms: 10 }),
    record({ code: "saturated", exit: 1, ms: 5, outcome: "refusal" }),
    record({ code: "saturated", exit: 1, ms: 6, outcome: "refusal" }),
    record({ exit: 1, ms: 50, outcome: "failure" }),
    record({ code: "node_unavailable", exit: 1, ms: 1, outcome: "fault" }),
  ]);
  assert.deepEqual(stats, {
    count: 6,
    failures: { none: 1 },
    faults: 1,
    ok: 2,
    p50: 6,
    p95: 50,
    refusals: { saturated: 2 },
  });
});

void test("growth is steady rise beyond a threshold, not a sawtooth or a spike", () => {
  const rule = { samples: 6, threshold: 10 };
  assert.equal(isRising([1, 5, 9, 13, 17, 21], rule), true);
  assert.equal(isRising([1, 5, 9, 13, 17], rule), false);
  assert.equal(isRising([10, 10, 10, 10, 10, 10], rule), false);
  assert.equal(isRising([1, 30, 1, 30, 1, 30], rule), false);
  assert.equal(isRising([1, 1, 1, 1, 1, 40], rule), false);
  assert.equal(isRising([1, 2, 3, 4, 5, 6], rule), false);
  assert.equal(isRising([50, 50, 1, 5, 9, 13, 17, 21], rule), true);
});

void test("growth findings name each rising metric and ignore missing values", () => {
  const samples = Array.from({ length: 6 }, (_, index) => ({
    fds: 10,
    rssBytes: index * 100,
    threads: index === 2 ? undefined : index,
  }));
  assert.deepEqual(
    growthFindings(samples, {
      rules: [
        { metric: "rssBytes", threshold: 100 },
        { metric: "fds", threshold: 1 },
        { metric: "threads", threshold: 1 },
      ],
      samples: 6,
    }),
    [{ first: 0, last: 500, metric: "rssBytes" }],
  );
});

void test("finds the missing event cursors after a read", () => {
  assert.deepEqual(seqGaps(3, [4, 5, 6]), []);
  assert.deepEqual(seqGaps(3, []), []);
  assert.deepEqual(seqGaps(3, [5, 6, 9]), [4, 7, 8]);
});

void test("a turn running past the threshold is stuck", () => {
  const running = new Map([
    ["turn_a", { sessionId: "session_a", since: 0 }],
    ["turn_b", { sessionId: "session_b", since: 250 }],
  ]);
  assert.deepEqual(
    stuckTurns(running, { now: 300, thresholdMilliseconds: 100 }),
    [{ runningMilliseconds: 300, sessionId: "session_a", turnId: "turn_a" }],
  );
  assert.deepEqual(
    stuckTurns(running, { now: 100, thresholdMilliseconds: 100 }),
    [],
  );
});

void test("tells a planned Node exit from a crash", () => {
  const plannedPids = new Set([20]);
  assert.equal(classifyExit({ pid: 10, plannedPids, previousPid: 10 }), "same");
  assert.equal(
    classifyExit({ pid: 20, plannedPids, previousPid: 10 }),
    "planned",
  );
  assert.equal(
    classifyExit({ pid: 30, plannedPids, previousPid: 10 }),
    "crash",
  );
  assert.equal(
    classifyExit({ pid: undefined, plannedPids, previousPid: 10 }),
    "crash",
  );
});

void test("an orphan is a process once below a Node and now below none", () => {
  const rows = [
    processRow(10, 1),
    processRow(11, 10),
    processRow(12, 11),
    processRow(13, 1),
    processRow(14, 1),
  ];
  const seen = new Set([
    "11 start-11",
    "12 start-12",
    "13 start-13",
    "99 start-99",
  ]);
  assert.deepEqual(orphansOf(rows, seen, [10]), ["13 start-13"]);
  assert.deepEqual(orphansOf(rows, seen, [10, 13]), []);
});

void test("a stray is an adopted lab process other than a Node", () => {
  const rows = parseCommands(
    [
      "  10     1 node /lab/services/node/dist/main.js",
      "  11    10 /lab/codex exec",
      "  12     1 /lab/codex exec",
      "  13     1 /usr/bin/other",
      "not a row",
    ].join("\n"),
  );
  assert.equal(rows.length, 4);
  assert.deepEqual(strayProcesses(rows, { markers: ["/lab/"], nodes: [10] }), [
    { command: "/lab/codex exec", pid: 12, ppid: 1 },
  ]);
});

void test("reads the GitHub repository of a remote and nothing else", () => {
  assert.equal(
    githubRepository("https://github.com/example/repo.git"),
    "example/repo",
  );
  assert.equal(
    githubRepository("git@github.com:example/repo.git\n"),
    "example/repo",
  );
  assert.equal(
    githubRepository("ssh://git@github.com/example/re.po"),
    "example/re.po",
  );
  assert.equal(
    githubRepository("https://example.com/example/repo.git"),
    undefined,
  );
  assert.equal(githubRepository("/tmp/fixture"), undefined);
});

void test("a soak prompt carries the gateway delay marker", () => {
  assert.match(
    soakPrompt({ delayMilliseconds: 1500, label: "n1-3" }),
    /n1-3 maia-soak-delay=1500$/u,
  );
});

void test("a coding Session holds its worktree until the prune window after its archive ends", () => {
  const now = worktreeWindowMilliseconds * 10;
  const coding = [
    {},
    { archivedAt: now - 1000 },
    { archivedAt: now - worktreeWindowMilliseconds },
    { archivedAt: now - worktreeWindowMilliseconds - 1 },
  ];
  assert.equal(allowedWorktrees({ coding, inFlight: 0, now }), 3);
  assert.equal(allowedWorktrees({ coding, inFlight: 2, now }), 5);
  assert.equal(allowedWorktrees({ coding: [], inFlight: 0, now }), 0);
});

void test("worktrees beyond the baseline and the allowance are excess", () => {
  assert.equal(excessWorktrees({ allowed: 2, baseline: 1, count: 3 }), 0);
  assert.equal(excessWorktrees({ allowed: 2, baseline: 1, count: 5 }), 2);
  assert.equal(excessWorktrees({ allowed: 0, baseline: 4, count: 3 }), 0);
});

void test("a suspect counts once two rounds in a row see it", () => {
  assert.deepEqual(confirmedSuspects(new Set(), ["a", "b"]), []);
  assert.deepEqual(confirmedSuspects(new Set(["a", "c"]), ["a", "b"]), ["a"]);
});

void test("a failed or lost turn raises an alert unless a fault or the soak's own stop explains it", () => {
  ["queued", "dispatching", "running"].forEach((state) => {
    assert.equal(turnEnding({ excused: false, state }), "open", state);
  });
  ["completed", "interrupted", "gone"].forEach((state) => {
    assert.equal(turnEnding({ excused: false, state }), "ended", state);
  });
  ["failed", "outcome-unknown"].forEach((state) => {
    assert.equal(turnEnding({ excused: false, state }), "alert", state);
    assert.equal(turnEnding({ excused: true, state }), "ended", state);
  });
});

void test("a fault's recovery needs a ready Node and a success while the run goes on", () => {
  assert.deepEqual(
    recoveryAlerts({ firstSuccessMilliseconds: 10, readyMilliseconds: 700 }),
    [],
  );
  assert.deepEqual(
    recoveryAlerts({ readyMilliseconds: 700 }).map(({ kind }) => kind),
    ["fault-no-success"],
  );
  assert.deepEqual(
    recoveryAlerts({ readyMilliseconds: 700, runEnded: true }),
    [],
  );
  assert.deepEqual(
    recoveryAlerts({ runEnded: true }).map(({ kind }) => kind),
    ["fault-not-ready"],
  );
});

void test("a pid runs the lab Node when its command names the Node and its exact profile", () => {
  const command =
    "/usr/bin/node /work/services/node/dist/bin/maia-node.mjs --profile dev-lab-1-abc";
  assert.equal(isLabNodeCommand(command, "dev-lab-1-abc"), true);
  assert.equal(isLabNodeCommand(command, "dev-lab-1-ab"), false);
  assert.equal(isLabNodeCommand(command, "dev-lab-2-abc"), false);
  assert.equal(
    isLabNodeCommand("/usr/bin/vim --profile dev-lab-1-abc", "dev-lab-1-abc"),
    false,
  );
});

void test("segment growth finds a slow leak the window rule misses, and ignores noise", () => {
  const rule = [{ metric: "rssBytes", threshold: 50 }];
  const slow = Array.from({ length: 40 }, (_, index) => ({
    rssBytes: 1000 + index * 3 + (index % 2 === 0 ? 20 : 0),
  }));
  assert.deepEqual(growthFindings(slow, { rules: rule, samples: 15 }), []);
  assert.deepEqual(segmentGrowth(slow, { fewest: 30, rules: rule }), [
    { first: 1021, last: 1111, metric: "rssBytes" },
  ]);
  assert.deepEqual(
    segmentGrowth(slow.slice(0, 20), { fewest: 30, rules: rule }),
    [],
  );
  const flat = Array.from({ length: 40 }, (_, index) => ({
    rssBytes: 1000 + (index % 5) * 30,
  }));
  assert.deepEqual(segmentGrowth(flat, { fewest: 30, rules: rule }), []);
});

void test("leftovers are the new processes and temporary entries", () => {
  assert.deepEqual(
    leftoversOf(
      { descendants: new Set(["1 a"]), tempEntries: 2 },
      { descendants: new Set(["1 a", "2 b"]), tempEntries: 5 },
    ),
    { processes: ["2 b"], tempEntries: 3 },
  );
  assert.deepEqual(
    leftoversOf(
      { descendants: new Set(["1 a"]), tempEntries: 4 },
      { descendants: new Set(), tempEntries: 1 },
    ),
    { processes: [], tempEntries: 0 },
  );
});

void test("a --project path names each Node's own clone with {node}", () => {
  assert.equal(projectPathOf("/work/{node}/app", "2"), "/work/2/app");
  assert.equal(projectPathOf("/work/app", "2"), "/work/app");
});
