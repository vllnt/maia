import assert from "node:assert/strict";
import test from "node:test";

import {
  actionStats,
  classify,
  classifyExit,
  confirmedSuspects,
  excessWorktrees,
  forkTurns,
  growthFindings,
  isLabNodeCommand,
  orphansOf,
  parseFaults,
  parseSoakOptions,
  projectPathOf,
  recoveryAlerts,
  redactMessage,
  seededRandom,
  seqGaps,
  strayProcesses,
  stuckMilliseconds,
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

void test("parses the soak flags with their defaults", () => {
  assert.deepEqual(parseSoakOptions([]), {
    faults: [],
    minutes: 60,
    pace: 20,
    projects: [],
    seed: 1,
  });
  const flags =
    "--minutes 10 --pace 15 --faults kill@7:3,restart@4:2 --project /tmp/a --project /tmp/b --out /tmp/out --seed 7 --max-load-per-cpu 4";
  assert.deepEqual(parseSoakOptions(flags.split(" ")), {
    faults: [
      { kind: "restart", minute: 4, node: "2" },
      { kind: "kill", minute: 7, node: "3" },
    ],
    maxLoadPerCpu: 4,
    minutes: 10,
    out: "/tmp/out",
    pace: 15,
    projects: ["/tmp/a", "/tmp/b"],
    seed: 7,
  });
});

void test("refuses soak flags out of bounds or unknown", () => {
  [
    ["--minutes", "0"],
    ["--minutes", "abc"],
    ["--pace", "0.5"],
    ["--seed", "-1"],
    ["--seed", "1.5"],
    ["--max-load-per-cpu", "0"],
    ["--stuck-minutes", "2"],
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

void test("a --project path names each Node's own clone with {node}", () => {
  assert.equal(projectPathOf("/work/{node}/app", "2"), "/work/2/app");
  assert.equal(projectPathOf("/work/app", "2"), "/work/app");
});

void test("a seed replays the same weighted choices, in proportion to the weights", () => {
  /** @type {ReadonlyArray<readonly [string, number]>} */
  const weights = [
    ["a", 1],
    ["none", 0],
    ["b", 3],
  ];
  /** @param {number} seed */
  const picks = (seed) => {
    const random = seededRandom(seed);
    return Array.from({ length: 4000 }, () => weightedChoice(random, weights));
  };
  assert.deepEqual(picks(3), picks(3));
  assert.notDeepEqual(picks(3), picks(4));
  assert.equal(picks(3).includes("none"), false);
  const share = picks(3).filter((name) => name === "b").length / 4000;
  assert.ok(share > 0.7 && share < 0.8, String(share));
});

void test("an expected refusal is not a failure, and a new code is a failure", () => {
  assert.equal(classify({ exit: 0 }), "ok");
  [
    "saturated",
    "storage_conflict",
    "resource_not_found",
    "turn_not_queued",
  ].forEach((code) => {
    assert.equal(classify({ code, exit: 1 }), "refusal", code);
  });
  [
    undefined,
    "cli_timeout",
    "internal_error",
    "invalid_argument",
    "a_new_code",
  ].forEach((code) => {
    assert.equal(classify({ code, exit: 1 }), "failure", code);
  });
  assert.equal(
    classify({ code: "node_unavailable", exit: 1, planned: true }),
    "fault",
  );
});

void test("action statistics count refusals and failures by code apart", () => {
  const call = { exit: 1, ms: 5 };
  const stats = actionStats([
    { ms: 30, outcome: "ok" },
    { ...call, code: "saturated", outcome: "refusal" },
    { ...call, outcome: "failure" },
    { ...call, code: "node_unavailable", outcome: "fault" },
  ]);
  assert.deepEqual(
    {
      failures: stats.failures,
      faults: stats.faults,
      ok: stats.ok,
      refusals: stats.refusals,
    },
    { failures: { none: 1 }, faults: 1, ok: 1, refusals: { saturated: 1 } },
  );
});

void test("an error message keeps no home folder and at most 200 characters", () => {
  assert.equal(
    redactMessage("Cannot read /home/someone/work/app.", "/home/someone"),
    "Cannot read $HOME/work/app.",
  );
  assert.equal(redactMessage("x".repeat(300), "/home/someone").length, 200);
});

/** One sample a minute from the epoch; the first ten minutes are a Node's warm-up. @param {ReadonlyArray<number | undefined>} values */
const samples = (values) =>
  values.map((rssBytes, index) => ({
    t: new Date(index * 60_000).toISOString(),
    ...(rssBytes === undefined ? {} : { rssBytes }),
  }));

/** Ten warm-up minutes, then the values. @param {ReadonlyArray<number | undefined>} values */
const settled = (values) =>
  samples([...Array.from({ length: 10 }, () => 1), ...values]);

/** @param {number} length @param {(index: number) => number} value */
const series = (length, value) =>
  Array.from({ length }, (_, index) => value(index));

void test("growth is a steady rise beyond the threshold, not a sawtooth, a spike or noise", () => {
  const rule = /** @type {const} */ ([["rssBytes", 100]]);
  assert.deepEqual(
    growthFindings(settled(series(15, (index) => index * 100)), rule),
    [{ first: 300, kind: "growth", last: 1100, metric: "rssBytes" }],
  );
  [
    (/** @type {number} */ index) => (index % 2 === 0 ? 1 : 300),
    (/** @type {number} */ index) => (index === 14 ? 900 : 1),
    (/** @type {number} */ index) => index,
  ].forEach((value) => {
    assert.deepEqual(growthFindings(settled(series(15, value)), rule), []);
  });
  const gap = series(15, (index) => index * 100).map((value, index) =>
    index === 2 ? undefined : value,
  );
  assert.deepEqual(growthFindings(settled(gap), rule), []);
});

void test("one low sample before a plateau is no growth: the overnight RSS window", () => {
  const megabytes = [
    117, 154, 156, 157, 158, 159, 161, 163, 167, 186, 186, 186, 186, 186, 186,
  ];
  const window = settled(megabytes.map((value) => value * 1e6));
  assert.deepEqual(growthFindings(window), []);
});

void test("a Node's warm-up from 117 MB, then a plateau falling from 196 to 177 MB, is no growth at any sample", () => {
  const warmUp = series(15, (index) => 117 + (index * 79) / 14);
  const plateau = series(40, (index) => 196 - (index * 19) / 39);
  const values = samples([...warmUp, ...plateau].map((value) => value * 1e6));
  values.forEach((_, index) => {
    assert.deepEqual(
      growthFindings(values.slice(0, index + 1)),
      [],
      String(index),
    );
  });
});

void test("slow growth finds a leak the window rule misses, from 30 settled samples on", () => {
  const leak = series(
    60,
    (index) => (186 + index * 2.5 + (index % 3) * 8) * 1e6,
  );
  assert.deepEqual(
    growthFindings(samples(leak)).map(({ kind, metric }) => [kind, metric]),
    [["slow-growth", "rssBytes"]],
  );
  const rule = /** @type {const} */ ([["rssBytes", 50]]);
  const slow = series(
    40,
    (index) => 1000 + index * 3 + (index % 2 === 0 ? 20 : 0),
  );
  assert.deepEqual(growthFindings(settled(slow), rule), [
    { first: 1021, kind: "slow-growth", last: 1111, metric: "rssBytes" },
  ]);
  assert.deepEqual(growthFindings(settled(slow.slice(0, 29)), rule), []);
  const flat = series(40, (index) => 1000 + (index % 5) * 30);
  assert.deepEqual(growthFindings(settled(flat), rule), []);
});

void test("finds the missing event cursors after a read", () => {
  assert.deepEqual(seqGaps(3, [4, 5, 6]), []);
  assert.deepEqual(seqGaps(3, []), []);
  assert.deepEqual(seqGaps(3, [5, 6, 9]), [4, 7, 8]);
});

void test("a turn open past the stuck time is stuck", () => {
  const open = /** @type {const} */ ([
    ["turn_a", { sessionId: "session_a", since: 0 }],
    ["turn_b", { sessionId: "session_b", since: 1000 }],
  ]);
  assert.deepEqual(stuckTurns(open, stuckMilliseconds + 1), [
    {
      runningMilliseconds: stuckMilliseconds + 1,
      sessionId: "session_a",
      turnId: "turn_a",
    },
  ]);
  assert.deepEqual(stuckTurns(open, stuckMilliseconds), []);
});

void test("a failed or lost turn raises an alert unless a stop of the soak's own or a planned Node stop since its start explains it", () => {
  ["queued", "dispatching", "running"].forEach((state) => {
    assert.equal(turnEnding({ explainedAt: 0, from: 1, state }), "open", state);
  });
  ["completed", "interrupted", "gone"].forEach((state) => {
    assert.equal(
      turnEnding({ explainedAt: 0, from: 1, state }),
      "ended",
      state,
    );
  });
  ["failed", "outcome-unknown"].forEach((state) => {
    assert.equal(
      turnEnding({ explainedAt: 0, from: 1, state }),
      "alert",
      state,
    );
    assert.equal(
      turnEnding({ explainedAt: 1, from: 1, state }),
      "ended",
      state,
    );
  });
});

/** @param {string} time */
const at = (time) => Date.parse(`2026-12-05T${time}Z`);

void test("the overnight kill explains a turn first seen lost after it", () => {
  const held = { explainedAt: at("07:50:01.801"), state: "outcome-unknown" };
  const heldTurn = { ...held, from: at("07:49:58.801") };
  const newerTurn = { ...held, from: at("07:49:58.801") };
  assert.equal(turnEnding(heldTurn), "ended");
  assert.equal(turnEnding(newerTurn), "ended");
  assert.equal(turnEnding({ ...held, from: at("07:50:30.000") }), "alert");
});

void test("a coding Session forks at its newest turn once it completed, another at any completed turn", () => {
  const completed = ["turn_a", "turn_b"];
  const done = { latestState: "completed", latestTurnId: "turn_c" };
  const running = { latestState: "running", latestTurnId: "turn_c" };
  assert.deepEqual(forkTurns({ coding: true, completed, ...done }), ["turn_c"]);
  assert.deepEqual(forkTurns({ coding: true, completed, ...running }), []);
  assert.deepEqual(forkTurns({ coding: false, completed, ...done }), [
    "turn_a",
    "turn_b",
    "turn_c",
  ]);
  assert.deepEqual(
    forkTurns({ coding: false, completed, ...running }),
    completed,
  );
  assert.deepEqual(forkTurns({ coding: false, completed: [] }), []);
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

void test("a fault's recovery needs a ready Node and a success while the run goes on", () => {
  assert.deepEqual(
    recoveryAlerts({ firstSuccessMilliseconds: 10, readyMilliseconds: 700 }),
    [],
  );
  assert.deepEqual(recoveryAlerts({ readyMilliseconds: 700 }), [
    "fault-no-success",
  ]);
  assert.deepEqual(
    recoveryAlerts({ readyMilliseconds: 700, runEnded: true }),
    [],
  );
  assert.deepEqual(recoveryAlerts({ runEnded: true }), ["fault-not-ready"]);
});

void test("a kill needs the command of the lab Node with this profile", () => {
  const command =
    "/usr/bin/node /work/services/node/dist/bin/maia-node.mjs --profile dev-lab-1-abc";
  assert.equal(isLabNodeCommand(command, "dev-lab-1-abc"), true);
  assert.equal(isLabNodeCommand(command, "dev-lab-1-ab"), false);
  assert.equal(
    isLabNodeCommand("/usr/bin/vim --profile dev-lab-1-abc", "dev-lab-1-abc"),
    false,
  );
});

void test("an orphan is a process once below a Node and now below none", () => {
  const rows = [
    processRow(10, 1),
    processRow(11, 10),
    processRow(12, 11),
    processRow(13, 1),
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

void test("a stray is a lab process the init process adopted, other than a root", () => {
  const output = [
    "  10     1 node /lab/services/node/dist/main.js",
    "  11    10 /lab/codex exec",
    "  12     1 /lab/codex exec",
    "  13     1 /usr/bin/other",
    "not a row",
  ].join("\n");
  assert.deepEqual(
    strayProcesses(output, { markers: ["/lab/"], roots: [10] }),
    [{ command: "/lab/codex exec", pid: 12 }],
  );
});

void test("a suspect counts once two rounds in a row see it", () => {
  assert.deepEqual(confirmedSuspects(new Set(), ["a", "b"]), []);
  assert.deepEqual(confirmedSuspects(new Set(["a", "c"]), ["a", "b"]), ["a"]);
});

void test("a coding Session may hold a worktree until the prune window after its archive ends", () => {
  const now = worktreeWindowMilliseconds * 10;
  const coding = [
    {},
    { archivedAt: now - 1000 },
    { archivedAt: now - worktreeWindowMilliseconds },
    { archivedAt: now - worktreeWindowMilliseconds - 1 },
  ];
  const at = { baseline: 1, coding, inFlight: 0, now };
  assert.equal(excessWorktrees({ ...at, count: 4 }), 0);
  assert.equal(excessWorktrees({ ...at, count: 6 }), 2);
  assert.equal(excessWorktrees({ ...at, count: 6, inFlight: 2 }), 0);
  assert.equal(
    excessWorktrees({ ...at, baseline: 4, coding: [], count: 3 }),
    0,
  );
});
