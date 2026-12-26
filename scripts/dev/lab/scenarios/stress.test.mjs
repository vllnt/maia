import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { decodeSnapshot } from "../../../metrics/snapshot/index.mjs";
import { compareSnapshots } from "../../../metrics/verdict/index.mjs";
import {
  barrier,
  everyStopped,
  fakeNodes,
  quietSystem,
  refusal,
  resting,
  roots,
  row,
  temporaryRepository,
} from "../fixtures/fake-nodes.mjs";
import { pick } from "../nodes/json.mjs";
import { planLab } from "../nodes/record.mjs";

import { requestedFailure } from "./gateway.mjs";
import * as stress from "./stress.mjs";

/** JSON `null`, which an unreadable Node answer can hold. */
const absent = /** @type {null} */ (JSON.parse("null"));

const defaults = { concurrency: 2, inject: {}, turns: 6 };

void test("parses the stress flags and their defaults", () => {
  assert.deepEqual(stress.parseStressOptions([]), defaults);
  assert.deepEqual(
    stress.parseStressOptions([
      "--concurrency",
      "3",
      "--turns",
      "10",
      "--inject",
      "http5xx=2,timeout=1",
      "--baseline",
      "previous/snapshot.json",
    ]),
    {
      baseline: "previous/snapshot.json",
      concurrency: 3,
      inject: { http5xx: 2, timeout: 1 },
      turns: 10,
    },
  );
});

void test("refuses a flag past its cap, an unknown failure and any other flag", () => {
  [
    ["--concurrency", "0"],
    ["--concurrency", "5"],
    ["--concurrency", "two"],
    ["--turns", "0"],
    ["--turns", "41"],
    ["--turns", "3", "--inject", "http5xx=4"],
    ["--inject", "http5xx"],
    ["--inject", "http5xx=0"],
    ["--inject", "slow=1"],
    ["--inject", "http5xx=1,http5xx=1"],
    ["--live"],
    ["--allow-real-gateway"],
    ["extra"],
  ].forEach((arguments_) => {
    assert.throws(
      () => stress.parseStressOptions(arguments_),
      Error,
      arguments_.join(" "),
    );
  });
});

void test("plans the turns of a Node, injected failures first", () => {
  assert.deepEqual(
    stress.planTurns({ inject: { http5xx: 1, timeout: 1 }, turns: 4 }),
    [
      { failure: "http5xx", ordinal: 1 },
      { failure: "timeout", ordinal: 2 },
      { failure: "none", ordinal: 3 },
      { failure: "none", ordinal: 4 },
    ],
  );
});

void test("puts the failure a turn must meet into its prompt", () => {
  const marked = stress.promptFor({
    failure: "malformed",
    ordinal: 7,
    run: "r1",
  });
  assert.equal(requestedFailure(marked), "malformed");
  assert.equal(
    requestedFailure(
      stress.promptFor({ failure: "none", ordinal: 7, run: "r1" }),
    ),
    undefined,
  );
  assert.match(marked, /turn=7/u);
});

void test("summarizes latencies with nearest-rank percentiles", () => {
  const hundred = Array.from({ length: 100 }, (_, index) => index + 1);
  assert.deepEqual(stress.latencySummary(hundred), {
    count: 100,
    p50: 50.5,
    p95: 95,
    p99: 99,
  });
  assert.deepEqual(stress.latencySummary([40, 10, 30, 20]), {
    count: 4,
    p50: 25,
    p95: 40,
    p99: 40,
  });
  assert.deepEqual(stress.latencySummary([]), { count: 0 });
});

const outcomeCases = [
  {
    expected: "refused:saturated",
    turn: { code: "saturated", created: false },
  },
  { expected: "refused:unknown", turn: { created: false } },
  {
    expected: "completed",
    turn: { created: true, exit: 0, state: "completed", stopped: true },
  },
  {
    expected: "failed:provider_unavailable",
    turn: {
      code: "provider_unavailable",
      created: true,
      exit: 70,
      state: "failed",
      stopped: true,
    },
  },
  {
    expected: "failed:unknown",
    turn: { created: true, exit: 70, state: "failed", stopped: true },
  },
  {
    expected: "deadline",
    turn: {
      created: true,
      exit: 74,
      finalState: "outcome-unknown",
      state: "running",
      stopped: true,
    },
  },
  {
    expected: "unsettled:running",
    turn: {
      created: true,
      exit: 74,
      finalState: "running",
      state: "running",
      stopped: true,
    },
  },
  {
    expected: "unsettled:completed",
    turn: {
      created: true,
      exit: 74,
      finalState: "completed",
      state: "running",
      stopped: true,
    },
  },
  {
    expected: "unsettled:missing",
    turn: { created: true, exit: 74, state: "running", stopped: true },
  },
  {
    expected: "unsettled:unstopped",
    turn: {
      created: true,
      exit: 74,
      finalState: "outcome-unknown",
      state: "running",
      stopped: false,
    },
  },
  {
    expected: "error:deadline_exceeded",
    turn: { code: "deadline_exceeded", created: true, exit: 74 },
  },
  {
    expected: "ended:outcome-unknown",
    turn: { created: true, exit: 0, state: "outcome-unknown", stopped: true },
  },
  {
    expected: "ended:completed",
    turn: { created: true, exit: 1, state: "completed", stopped: true },
  },
  {
    expected: "error:cli_etimedout",
    turn: { code: "cli_etimedout", created: true, exit: 1 },
  },
];

void test("classifies how a turn ended, and a deadline needs verified evidence", () => {
  outcomeCases.forEach(({ expected, turn }) => {
    assert.equal(stress.outcomeOf(turn), expected);
  });
});

/** @type {ReadonlyArray<import("./stress.mjs").Failure>} */
const failures = ["none", "http5xx", "malformed", "timeout"];

void test("names the outcome each injected failure must end as", () => {
  assert.deepEqual(
    failures.map((mode) => stress.expectedOutcome(mode)),
    [
      "completed",
      "failed:provider_unavailable",
      "failed:runtime_failed",
      "deadline",
    ],
  );
});

void test("reads ps cpu time in every format", () => {
  assert.equal(stress.parseCpuTime("0:03.97"), 3970);
  assert.equal(stress.parseCpuTime("1:02:03"), 3_723_000);
  assert.equal(stress.parseCpuTime("1-02:03:04"), 93_784_000);
  assert.equal(stress.parseCpuTime("00:00:12"), 12_000);
});

void test("reads the process table from ps, with each start time", () => {
  assert.deepEqual(
    stress.parseProcesses(
      [
        "  10     1  2048  0:01.50 Thu Oct 23 07:52:10 2026",
        "",
        " 11    10   512  0:00.25 Thu Oct 23 07:52:11 2026",
      ].join("\n"),
    ),
    [
      {
        cpuMilliseconds: 1500,
        pid: 10,
        ppid: 1,
        rssBytes: 2_097_152,
        started: "Thu Oct 23 07:52:10 2026",
      },
      {
        cpuMilliseconds: 250,
        pid: 11,
        ppid: 10,
        rssBytes: 524_288,
        started: "Thu Oct 23 07:52:11 2026",
      },
    ],
  );
});

void test("fails on a ps row it cannot read, instead of dropping it", () => {
  [
    "bad line",
    "  10     1  2048  0:01.50",
    "  x     1  2048  0:01.50 Thu Oct 23 07:52:10 2026",
  ].forEach((output) => {
    assert.throws(() => stress.parseProcesses(output), /cannot read/u);
  });
});

void test("reads the listening sockets from lsof", () => {
  assert.deepEqual(
    stress.parseListeners("p10\nn127.0.0.1:28110\nn[::1]:28111\np12\nn*:80\n"),
    ["10 127.0.0.1:28110", "10 [::1]:28111", "12 *:80"],
  );
});

void test("tells lsof finding nothing from a command that failed", () => {
  const done = { status: 0, stderr: "", stdout: "p1\n" };
  assert.equal(stress.commandOutput(done, "ps"), "p1\n");
  assert.equal(
    stress.commandOutput({ status: 1, stderr: "", stdout: "" }, "lsof"),
    "",
  );
  [
    { status: 1, stderr: "lsof: bad option", stdout: "" },
    { status: 2, stderr: "", stdout: "" },
    {
      error: new Error("spawn ENOENT"),
      status: absent,
      stderr: "",
      stdout: "",
    },
    { signal: "SIGKILL", status: absent, stderr: "", stdout: "" },
  ].forEach((result) => {
    assert.throws(() => stress.commandOutput(result, "lsof"), /lsof/u);
  });
});

void test("finds every descendant of a process", () => {
  const rows = [
    [10, 1],
    [11, 10],
    [12, 11],
    [13, 10],
    [20, 1],
    [21, 20],
  ].map(([pid = 0, ppid = 0]) => ({
    cpuMilliseconds: 0,
    pid,
    ppid,
    rssBytes: 0,
    started: "t",
  }));
  assert.deepEqual(stress.descendantPids(rows, [10]).toSorted(), [11, 12, 13]);
  assert.deepEqual(
    stress.descendantPids(rows, [10, 20]).toSorted(),
    [11, 12, 13, 21],
  );
  assert.deepEqual(stress.descendantPids(rows, [99]), []);
});

const usage = [{ cpuMilliseconds: 800, name: "1", peakRssBytes: 150_000_000 }];

/** @param {number} samples @param {number} base */
const latencies = (samples, base) =>
  Array.from({ length: samples }, (_, index) => base + index * 3);

/** @param {ReadonlyArray<number>} values */
const snapshotOf = (values) =>
  decodeSnapshot({
    createdAt: "2026-10-23T10:00:00.000Z",
    environment: {
      arch: "arm64",
      ci: false,
      cpuCount: 12,
      cpuModel: "Test CPU",
      loadAverage: [1, 1, 1],
      memoryBytes: 1,
      node: "v24.24.0",
      platform: "darwin",
    },
    measurements: stress.measurementsOf(values, {
      nodes: usage,
      turnsPerMinute: 10,
    }),
    schema: "maia.metrics/v1",
    source: { dirty: false, revision: "a".repeat(40) },
    suites: ["lab"],
  });

/** @param {ReadonlyArray<import("../../../metrics/snapshot/index.mjs").Measurement>} measurements @param {string} metric */
const valueOf = (measurements, metric) => {
  const found = measurements.find((entry) => entry.metric === metric);
  return found !== undefined && "value" in found ? found.value : undefined;
};

void test("records a run as a maia.metrics/v1 snapshot of the lab suite", () => {
  const { measurements } = snapshotOf(latencies(10, 100));
  assert.deepEqual(measurements.map(({ metric }) => metric).toSorted(), [
    "lab.stress.node.cpu.ms",
    "lab.stress.node.rss.bytes",
    "lab.stress.turn.ms",
    "lab.stress.turns_per_minute",
  ]);
  assert.equal(valueOf(measurements, "lab.stress.turns_per_minute"), 10);
  assert.equal(valueOf(measurements, "lab.stress.node.rss.bytes"), 150_000_000);
  assert.equal(valueOf(measurements, "lab.stress.node.cpu.ms"), 800);
  assert.equal(valueOf(measurements, "lab.stress.turn.ms"), 113.5);
});

void test("says why the latency is unavailable when no turn completed", () => {
  const { measurements } = snapshotOf([]);
  const latency = measurements.find(
    ({ metric }) => metric === "lab.stress.turn.ms",
  );
  assert.equal(latency !== undefined && "reason" in latency, true);
});

void test("compares stored runs as trends: a slower run warns of nothing and fails nothing", () => {
  const rows = compareSnapshots({
    base: snapshotOf(latencies(12, 100)),
    head: snapshotOf(latencies(12, 400)),
    mode: "stored",
  });
  assert.equal(
    rows.find(({ metric }) => metric === "lab.stress.turn.ms")?.verdict,
    "trend",
  );
  assert.equal(
    rows.some(({ verdict }) => verdict === "warn" || verdict === "fail"),
    false,
  );
});

/** @type {Array<string>} */
const temporaryRoots = [];

after(() => {
  temporaryRoots.forEach((root) => {
    rmSync(dirname(root), { force: true, recursive: true });
  });
});

const gitRoot = () => {
  const root = temporaryRepository();
  temporaryRoots.push(root);
  return root;
};

const injected = { http5xx: 1, malformed: 1, timeout: 1 };
let clock = Date.parse("2026-10-23T10:00:00.000Z");

/** @param {import("../fixtures/fake-nodes.mjs").Fake} fake @param {string} root @param {Readonly<{ clock?: import("./stress.mjs").Clock; count?: number; now?: () => Date; options?: Partial<import("./stress.mjs").StressOptions>; receiptWindowMilliseconds?: number; settleMilliseconds?: number; signal?: AbortSignal; system?: import("./stress.mjs").System }>} [overrides] */
const stressWith = (fake, root, overrides = {}) => {
  const { count = 2, options, ...rest } = overrides;
  const lab = planLab({ count, root, tmpdir: tmpdir() });
  return stress.runStress({
    cli: fake.cli,
    cliAsync: fake.cliAsync,
    gatewayPort: 0,
    nodes: lab.nodes.map((node, index) => ({
      ...node,
      pid: roots[index] ?? 0,
    })),
    now: () => new Date((clock += 1000)),
    options: { ...defaults, inject: injected, turns: 5, ...options },
    receiptWindowMilliseconds: 100,
    root,
    sampleMilliseconds: 5,
    settleMilliseconds: 0,
    system: quietSystem(),
    ...rest,
  });
};

/** Whether a promise is still pending after a moment. @param {Promise<unknown>} promise */
const stillPending = async (promise) =>
  await Promise.race([
    promise.then(
      () => false,
      () => false,
    ),
    delay(60).then(() => true),
  ]);

/** The status the gateway answers with, or `down`. @param {string | undefined} url */
const gatewayStatus = async (url) =>
  await globalThis.fetch(url ?? "").then(
    (response) => response.status,
    () => "down",
  );

/** @param {string} path @returns {unknown} */
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** @param {string} directory */
const readResults = (directory) =>
  readFileSync(join(directory, "results.ndjson"), "utf8")
    .trim()
    .split("\n")
    .map((line) => ({
      node: pick(JSON.parse(line), "node"),
      outcome: pick(JSON.parse(line), "outcome"),
    }));

const injectedOutcomes = [
  "completed",
  "completed",
  "deadline",
  "failed:provider_unavailable",
  "failed:runtime_failed",
];

const gatewayCounts = {
  aborted: 0,
  http5xx: 2,
  malformed: 2,
  ok: 4,
  requests: 10,
  timeout: 2,
};

void test("runs the load on every Node: each injected failure reaches the gateway and ends as its typed outcome", async () => {
  const fake = fakeNodes();
  const result = await stressWith(fake, gitRoot());
  assert.equal(result.failed, false);
  assert.match(result.directory, /\.artifacts[/\\]lab[/\\]stress[/\\]/u);
  assert.deepEqual(readdirSync(result.directory).toSorted(), [
    "manifest.json",
    "results.ndjson",
    "snapshot.json",
  ]);
  const lines = readResults(result.directory);
  assert.equal(lines.length, 10);
  assert.deepEqual(
    lines
      .filter(({ node }) => node === "1")
      .map(({ outcome }) => outcome)
      .toSorted(),
    injectedOutcomes,
  );
  assert.deepEqual(result.summary.gateway, gatewayCounts);
  assert.equal(everyStopped([...fake.sessions.values()]), true);
});

void test("gives every create its own command ID from the run, the Node and the ordinal", async () => {
  const fake = fakeNodes();
  const result = await stressWith(fake, gitRoot());
  const ids = fake.calls
    .filter((call) => call[1] === "create")
    .map((call) => call[call.indexOf("--command-id") + 1] ?? "");
  assert.equal(new Set(ids).size, 10);
  assert.ok(ids.includes(`${result.run}-1-1`));
  assert.ok(ids.includes(`${result.run}-2-5`));
  ids.forEach((id) => {
    assert.match(id, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
  });
});

void test("records the manifest summary, a lab snapshot and a throughput of settled turns", async () => {
  const result = await stressWith(fakeNodes(), gitRoot());
  const manifest = readJson(join(result.directory, "manifest.json"));
  assert.equal(pick(manifest, "scenario"), "stress");
  assert.equal(pick(manifest, "summary", "turns"), 10);
  assert.equal(pick(manifest, "summary", "unexpected"), 0);
  assert.equal(pick(manifest, "summary", "settled"), 10);
  assert.equal(pick(manifest, "bounds", "nodes"), 2);
  const snapshot = decodeSnapshot(
    readJson(join(result.directory, "snapshot.json")),
  );
  assert.equal(snapshot.suites[0], "lab");
});

void test("counts only verified turns in the throughput, and fails a run of refusals", async () => {
  const fake = fakeNodes({ saturated: true });
  const refused = await stressWith(fake, gitRoot());
  assert.equal(refused.failed, true);
  assert.equal(refused.summary.outcomes["refused:saturated"], 10);
  assert.equal(refused.summary.settled, 0);
  assert.equal(refused.summary.turnsPerMinute, 0);
  assert.deepEqual(refused.summary.unresolved, []);
});

void test("stops dequeuing, stops every Session and rethrows when a worker fails", async () => {
  const fake = fakeNodes({
    rejectWait: (message) => message.includes("turn=2"),
  });
  await assert.rejects(stressWith(fake, gitRoot()), /wait broke/u);
  const created = fake.sessions.size;
  assert.equal(everyStopped([...fake.sessions.values()]), true);
  await delay(150);
  assert.equal(fake.sessions.size, created);
  assert.ok(created < 10, `${String(created)} Sessions were created`);
});

void test(
  "cancels a pending wait on a signal, stops every Session and writes the evidence",
  { timeout: 10_000 },
  async () => {
    const controller = new globalThis.AbortController();
    const fake = fakeNodes({
      holdWait: true,
      onWait: () => {
        controller.abort(new Error("interrupted"));
      },
    });
    const result = await stressWith(fake, gitRoot(), {
      signal: controller.signal,
    });
    assert.equal(result.failed, true);
    assert.equal(result.summary.interrupted, true);
    assert.ok(
      fake.sessions.size <= 4,
      `${String(fake.sessions.size)} Sessions`,
    );
    assert.equal(everyStopped([...fake.sessions.values()]), true);
    assert.equal(readdirSync(result.directory).includes("snapshot.json"), true);
  },
);

void test("stops a Session the create answered without a turn", async () => {
  const fake = fakeNodes({ answerCreate: "partial" });
  const result = await stressWith(fake, gitRoot(), {
    options: { inject: {}, turns: 2 },
  });
  assert.equal(result.failed, true);
  assert.equal(fake.sessions.size, 4);
  assert.equal(everyStopped([...fake.sessions.values()]), true);
  assert.deepEqual(result.summary.unresolved, []);
  assert.equal(
    fake.calls.some((call) => call[2] === "wait"),
    false,
  );
});

void test("finds the Session of a create whose answer was lost, through its receipt", async () => {
  const fake = fakeNodes({ answerCreate: "lost" });
  const result = await stressWith(fake, gitRoot(), {
    options: { inject: {}, turns: 2 },
  });
  assert.equal(result.failed, true);
  assert.equal(fake.sessions.size, 4);
  assert.equal(everyStopped([...fake.sessions.values()]), true);
  assert.deepEqual(result.summary.unresolved, []);
});

void test("reports the command ID of a create it cannot reconcile", async () => {
  const fake = fakeNodes({ answerCreate: "lost", receiptStatus: 70 });
  const result = await stressWith(fake, gitRoot(), {
    options: { inject: {}, turns: 1 },
  });
  assert.equal(result.failed, true);
  assert.equal(result.summary.unresolved.length, 2);
  assert.ok(result.summary.unresolved.join(" ").includes(`${result.run}-1-1`));
});

void test(
  "reconciles a create that an interrupt cut off while it was pending",
  { timeout: 10_000 },
  async () => {
    const reached = barrier();
    const release = barrier();
    const controller = new globalThis.AbortController();
    const fake = fakeNodes({
      answerCreate: "lost",
      beforeAnswer: async () => {
        reached.resolve();
        await release.promise;
      },
    });
    const running = stressWith(fake, gitRoot(), { signal: controller.signal });
    await reached.promise;
    controller.abort(new Error("interrupted"));
    assert.equal(await stillPending(running), true);
    release.resolve();
    const result = await running;
    assert.equal(result.summary.interrupted, true);
    assert.equal(result.failed, true);
    assert.equal(everyStopped([...fake.sessions.values()]), true);
    assert.deepEqual(result.summary.unresolved, []);
    assert.ok(
      fake.sessions.size <= 4,
      `${String(fake.sessions.size)} Sessions`,
    );
  },
);

/** Virtual time for a receipt search that waits for a commit: a pause ends when the Nodes have committed, then moves the clock, so a stall of the host cannot spend the window before the commit. A pause rejects when `signal` aborts first. @param {Promise<unknown>} committed @param {AbortSignal} signal */
const clockAfter = (committed, signal) => {
  const time = { now: 0 };
  const never = new Promise((_resolve, reject) => {
    signal.addEventListener(
      "abort",
      () => {
        reject(new Error("commit never happened"));
      },
      { once: true },
    );
  });
  return {
    now: () => time.now,
    sleep: async (/** @type {number} */ milliseconds) => {
      await Promise.race([committed, never]);
      time.now += milliseconds;
    },
  };
};

/** A controller that aborts when `signal` does. @param {AbortSignal} signal */
const haltedBy = (signal) => {
  const halt = new globalThis.AbortController();
  signal.addEventListener(
    "abort",
    () => {
      halt.abort();
    },
    { once: true },
  );
  return halt;
};

/** @param {import("../fixtures/fake-nodes.mjs").Fake} fake @param {Readonly<{ failed: boolean; summary: Readonly<{ unresolved: ReadonlyArray<string> }> }>} result */
const assertCommitted = (fake, result) => {
  assert.equal(fake.sessions.size, 2);
  assert.equal(everyStopped([...fake.sessions.values()]), true);
  assert.deepEqual(result.summary.unresolved, []);
  assert.equal(result.failed, true);
};

/** A run whose Nodes commit each create after the first receipt lookup, while the CLI answers as `behavior` says. When the test ends or its own signal aborts, the run halts and the test waits for it, so a commit that never comes leaves nothing running. @param {import("../fixtures/fake-nodes.mjs").Behavior} behavior @param {AbortSignal} testSignal */
const commitAfterFirstLookup = async (behavior, testSignal) => {
  const looked = barrier();
  const commit = barrier();
  const fake = fakeNodes({
    commitGate: () => commit.promise,
    onReceipt: () => {
      looked.resolve();
    },
    ...behavior,
  });
  const halt = haltedBy(testSignal);
  const running = stressWith(fake, gitRoot(), {
    clock: clockAfter(commit.promise, halt.signal),
    options: { concurrency: 1, inject: {}, turns: 1 },
    receiptWindowMilliseconds: 1000,
    signal: halt.signal,
  });
  try {
    await looked.promise;
    assert.equal(fake.sessions.size, 0);
    commit.resolve();
    assertCommitted(fake, await running);
  } finally {
    halt.abort();
    await Promise.allSettled([running]);
  }
};

void test(
  "finds a Session that commits after the CLI failed and after the first receipt lookup",
  { timeout: 10_000 },
  async ({ signal }) => {
    await commitAfterFirstLookup({}, signal);
  },
);

/** @param {string} commandId @param {string} code @returns {import("../nodes/cli.mjs").CliResult} */
const unknownBatchItem = (commandId, code) => ({
  status: 76,
  value: {
    ok: false,
    result: {
      command: "session.create.tasks",
      result: {
        items: [
          {
            error: {
              _tag: "MaiaError",
              code,
              commandId,
              kind: "outcome_unknown",
              operationId: "session.create",
              retryable: true,
            },
            line: 1,
            receipts: {},
            recovery: { commandId },
            stage: "unknown",
          },
        ],
        workspaceId: "workspace_01",
      },
    },
  },
});

/** The CLI's answers to a create whose outcome it could not tell, in the shapes it writes. @type {ReadonlyArray<readonly [string, (commandId: string) => import("../nodes/cli.mjs").CliResult]>} */
const unknownAnswers = [
  [
    "a create batch item with an unknown outcome",
    (commandId) => unknownBatchItem(commandId, "outcome_unknown"),
  ],
  [
    "a failure with the outcome_unknown code",
    (commandId) => ({
      status: 76,
      value: {
        error: {
          code: "outcome_unknown",
          message: "Local request outcome unknown.",
          retryable: false,
        },
        ok: false,
        recovery: { commandId },
      },
    }),
  ],
  [
    "a create batch item at the unknown stage under another code",
    (commandId) => unknownBatchItem(commandId, "future_code"),
  ],
];

unknownAnswers.forEach(([label, lostAnswer]) => {
  void test(
    `finds the Session of a create the CLI answered as ${label}`,
    { timeout: 10_000 },
    async ({ signal }) => {
      await commitAfterFirstLookup({ lostAnswer }, signal);
    },
  );
});

/** Virtual time for the receipt search: a pause, a slow lookup and each read of the clock (by `tick`) move it, and a lookup that outlasts its timeout ends there with `cli_timeout`. @param {import("../fixtures/fake-nodes.mjs").Fake} fake @param {Readonly<{ duration: number; tick: number }>} slowness */
const slowReceipts = (fake, { duration, tick }) => {
  const time = { now: 0, reads: /** @type {Array<number>} */ ([]) };
  /** @type {Array<{ at: number; timeout: number }>} */
  const lookups = [];
  /** @type {import("../nodes/cli.mjs").CliAsync} */
  const cliAsync = async (node, arguments_, options) => {
    if (arguments_[0] !== "receipt") {
      return fake.cliAsync(node, arguments_, options);
    }
    const timeout = options?.timeout ?? Number.POSITIVE_INFINITY;
    lookups.push({ at: time.now, timeout });
    time.now += Math.min(duration, timeout);
    return duration > timeout
      ? refusal(1, "cli_timeout")
      : fake.cliAsync(node, arguments_, options);
  };
  const clock = {
    now: () => {
      time.now += tick;
      time.reads.push(time.now);
      return time.now;
    },
    sleep: (/** @type {number} */ milliseconds) => {
      time.now += milliseconds;
      return Promise.resolve();
    },
  };
  return { cliAsync, clock, lookups, time };
};

/** One create's receipt search on a Node whose lookups each take `duration` virtual milliseconds, in a `window` of 5 s unless it says otherwise, on a clock whose every read costs `tick`. Returns the deadline: the first read of the clock plus the window. @param {Readonly<{ duration: number; tick?: number; window?: number }>} setup */
const searchWithSlowLookups = async ({ duration, tick = 0, window = 5000 }) => {
  const commit = barrier();
  const fake = fakeNodes({ commitGate: () => commit.promise });
  const { cliAsync, clock, lookups, time } = slowReceipts(fake, {
    duration,
    tick,
  });
  const result = await stressWith({ ...fake, cliAsync }, gitRoot(), {
    clock,
    count: 1,
    options: { concurrency: 1, inject: {}, turns: 1 },
    receiptWindowMilliseconds: window,
  });
  commit.resolve();
  return {
    deadline: (time.reads[0] ?? 0) + window,
    elapsed: time.now,
    lookups,
    result,
  };
};

[700, 1500, 29_000].forEach((duration) => {
  void test(
    `ends the receipt search at its deadline when each lookup takes ${String(duration)} ms`,
    { timeout: 10_000 },
    async () => {
      const { deadline, elapsed, lookups, result } =
        await searchWithSlowLookups({ duration });
      assert.ok(elapsed <= deadline, `${String(elapsed)} ms of search`);
      lookups.forEach(({ at, timeout }) => {
        assert.ok(
          at + timeout <= deadline,
          `a lookup at ${String(at)} ms may run ${String(timeout)} ms`,
        );
      });
      assert.equal(result.summary.unresolved.length, 1);
      assert.ok(
        result.summary.unresolved.join(" ").includes(`${result.run}-1-1`),
      );
    },
  );
});

void test(
  "gives a lookup a whole-millisecond timeout that ends within a deadline between milliseconds",
  { timeout: 10_000 },
  async () => {
    const { deadline, lookups, result } = await searchWithSlowLookups({
      duration: 29_000,
      tick: 0.25,
    });
    assert.ok(lookups.length > 0);
    lookups.forEach(({ at, timeout }) => {
      assert.ok(
        Number.isInteger(timeout) && timeout >= 1,
        `a timeout of ${String(timeout)} ms`,
      );
      assert.ok(
        at + timeout <= deadline,
        `a lookup at ${String(at)} ms may run ${String(timeout)} ms to ${String(deadline)} ms`,
      );
    });
    assert.equal(result.summary.unresolved.length, 1);
  },
);

void test(
  "skips the lookup when less than a millisecond of the budget is left, and keeps the command ID unresolved",
  { timeout: 10_000 },
  async () => {
    const { lookups, result } = await searchWithSlowLookups({
      duration: 1500,
      tick: 0.25,
      window: 1,
    });
    assert.deepEqual(lookups, []);
    assert.equal(result.summary.unresolved.length, 1);
    assert.ok(
      result.summary.unresolved.join(" ").includes(`${result.run}-1-1`),
    );
  },
);

void test("keeps the command ID unresolved when no receipt appears within the window", async () => {
  const commit = barrier();
  const fake = fakeNodes({ commitGate: () => commit.promise });
  const result = await stressWith(fake, gitRoot(), {
    options: { concurrency: 1, inject: {}, turns: 1 },
    receiptWindowMilliseconds: 50,
  });
  commit.resolve();
  assert.equal(result.failed, true);
  assert.equal(result.summary.unresolved.length, 2);
  assert.ok(result.summary.unresolved.join(" ").includes(`${result.run}-1-1`));
  assert.ok(result.summary.unresolved.join(" ").includes(`${result.run}-2-1`));
});

void test(
  "does not wait for a receipt after a refusal the Node gave",
  { timeout: 10_000 },
  async () => {
    const fake = fakeNodes({ saturated: true });
    const result = await stressWith(fake, gitRoot(), {
      options: { concurrency: 1, inject: {}, turns: 1 },
      receiptWindowMilliseconds: 60_000,
    });
    assert.equal(result.failed, true);
    assert.deepEqual(result.summary.unresolved, []);
    assert.equal(result.summary.outcomes["refused:saturated"], 2);
  },
);

/** @type {ReadonlyArray<readonly [string, import("../fixtures/fake-nodes.mjs").Behavior, string]>} */
const deadlineEvidence = [
  ["a Session that does not stop", { stopStatus: 75 }, "unsettled:unstopped"],
  [
    "a final state of completed",
    { afterStop: "completed" },
    "unsettled:completed",
  ],
  ["a final state of running", { afterStop: "running" }, "unsettled:running"],
  ["a wait answer without a turn", { waitWithoutTurn: true }, "error:unknown"],
];

void test("does not call a turn a deadline on missing or contradictory evidence", async () => {
  await Promise.all(
    deadlineEvidence.map(async ([label, behavior, outcome]) => {
      const result = await stressWith(fakeNodes(behavior), gitRoot(), {
        options: { inject: { timeout: 1 }, turns: 2 },
      });
      assert.equal(result.failed, true, label);
      assert.equal(result.summary.outcomes[outcome], 2, label);
      assert.equal(result.summary.outcomes.deadline, undefined, label);
    }),
  );
});

void test("reports the Sessions it could not stop", async () => {
  const result = await stressWith(fakeNodes({ stopStatus: 75 }), gitRoot(), {
    options: { inject: {}, turns: 2 },
  });
  assert.equal(result.failed, true);
  assert.equal(result.summary.unresolved.length, 4);
});

void test(
  "keeps the gateway open until a delayed stop is done",
  { timeout: 10_000 },
  async () => {
    const stopping = barrier();
    const release = barrier();
    const fake = fakeNodes({
      onStop: async () => {
        stopping.resolve();
        await release.promise;
      },
    });
    const running = stressWith(fake, gitRoot(), {
      options: { concurrency: 1, inject: {}, turns: 1 },
    });
    await stopping.promise;
    const url = fake.urls.get("1");
    assert.equal(await gatewayStatus(url), 404);
    assert.equal(await stillPending(running), true);
    release.resolve();
    const result = await running;
    assert.equal(result.failed, false);
    assert.equal(everyStopped([...fake.sessions.values()]), true);
    assert.equal(await gatewayStatus(url), "down");
  },
);

/** Makes the results file of every run in the repository a folder, so the first write to it fails. @param {string} root */
const blockResults = (root) => () => {
  const runs = join(root, ".artifacts", "lab", "stress");
  readdirSync(runs).forEach((run) => {
    mkdirSync(join(runs, run, "results.ndjson"), { recursive: true });
  });
};

void test(
  "joins every worker and stops every Session when the evidence cannot be written",
  { timeout: 10_000 },
  async () => {
    const stopping = barrier();
    const release = barrier();
    const root = gitRoot();
    let stops = 0;
    const fake = fakeNodes({
      onCreate: blockResults(root),
      onStop: async () => {
        stops += 1;
        if (stops < 2) return;
        stopping.resolve();
        await release.promise;
      },
    });
    const running = stressWith(fake, root, {
      options: { concurrency: 1, inject: {}, turns: 1 },
    });
    const rejected = assert.rejects(running, Error);
    await stopping.promise;
    await delay(30);
    assert.equal(await stillPending(running), true);
    assert.equal(await gatewayStatus(fake.urls.get("1")), 404);
    release.resolve();
    await rejected;
    assert.equal(everyStopped([...fake.sessions.values()]), true);
    assert.equal(await gatewayStatus(fake.urls.get("1")), "down");
  },
);

void test("fails a process that outlives the run, even after its parent exited, and the sockets it holds", async () => {
  const fake = fakeNodes();
  const system = quietSystem({
    listeners: (pids) => (pids.includes(500) ? ["500 127.0.0.1:9"] : []),
    rows: () =>
      fake.sessions.size === 0
        ? resting
        : [
            ...resting,
            row(500, everyStopped([...fake.sessions.values()]) ? 1 : 100, "t1"),
          ],
  });
  const result = await stressWith(fake, gitRoot(), { system });
  assert.equal(result.failed, true);
  assert.deepEqual(result.summary.leftovers, {
    ports: ["500 127.0.0.1:9"],
    processes: ["500 t1"],
  });
});

void test("does not blame a reused process ID for the sockets of another process", async () => {
  const fake = fakeNodes();
  const system = quietSystem({
    listeners: (pids) => (pids.includes(500) ? ["500 127.0.0.1:9"] : []),
    rows: () => {
      if (fake.sessions.size === 0) return resting;
      return everyStopped([...fake.sessions.values()])
        ? [...resting, row(500, 1, "t2")]
        : [...resting, row(500, 100, "t1")];
    },
  });
  const result = await stressWith(fake, gitRoot(), { system });
  assert.deepEqual(result.summary.leftovers, { ports: [], processes: [] });
  assert.equal(result.failed, false);
});

void test("fails when a Node is replaced, and blames its replacement for nothing", async () => {
  let reads = 0;
  const sockets = ["101 a", "201 b", "300 c", "700 d"];
  const system = quietSystem({
    listeners: (pids) =>
      reads < 3
        ? []
        : sockets.filter((entry) => pids.includes(Number.parseInt(entry, 10))),
    rows: () => {
      reads += 1;
      if (reads < 2) return resting;
      if (reads < 3) return [...resting, row(300, 101, "t1")];
      return [
        row(100, 1),
        row(101, 1, "restarted"),
        row(201, 101, "t3"),
        row(300, 101, "t1"),
        row(700, 1, "t4"),
      ];
    },
  });
  const result = await stressWith(fakeNodes(), gitRoot(), { system });
  assert.equal(result.failed, true);
  assert.match(result.summary.observation.join("; "), /Node 2.*replaced/u);
  assert.deepEqual(result.summary.leftovers, {
    ports: ["300 c"],
    processes: ["300 t1"],
  });
});

void test("gives two runs that start at the same instant their own run and command IDs", async () => {
  const root = gitRoot();
  const at = new Date("2026-10-23T12:00:00.000Z");
  const [first, second] = [fakeNodes(), fakeNodes()];
  const options = { inject: {}, turns: 1 };
  const one = await stressWith(first, root, { now: () => at, options });
  const two = await stressWith(second, root, { now: () => at, options });
  assert.notEqual(one.run, two.run);
  assert.notEqual(one.directory, two.directory);
  const ids = [...first.commands.keys(), ...second.commands.keys()];
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, ids.length);
  assert.match(one.run, /^2026-10-23T12-00-00-000Z-[0-9a-f]{8}$/u);
});

void test("fails, rather than crashes, when ps or lsof stops answering mid-run", async () => {
  let reads = 0;
  const system = quietSystem({
    rows: () => {
      reads += 1;
      if (reads > 2) throw new Error("ps failed");
      return resting;
    },
  });
  const result = await stressWith(fakeNodes(), gitRoot(), { system });
  assert.equal(result.failed, true);
  assert.match(result.summary.observation.join("; "), /ps failed/u);
});

void test("fails when a Node leaves the process table during the run", async () => {
  let reads = 0;
  const system = quietSystem({
    rows: () => {
      reads += 1;
      return resting.filter(({ pid }) => reads < 3 || pid !== 101);
    },
  });
  const result = await stressWith(fakeNodes(), gitRoot(), { system });
  assert.equal(result.failed, true);
  assert.match(result.summary.observation.join("; "), /Node 2/u);
});

/** @param {Record<string, unknown>} fields @returns {(baseUrl: string) => unknown} */
const connectionWith = (fields) => (baseUrl) => ({
  executor: "gateway",
  gateway: { baseUrl },
  name: "lab-stress",
  state: "enabled",
  ...fields,
});

/** @type {ReadonlyArray<readonly [string, (baseUrl: string) => unknown]>} */
const wrongConnections = [
  [
    "a gateway elsewhere",
    connectionWith({ gateway: { baseUrl: "https://proxy.example.invalid" } }),
  ],
  [
    "another loopback port",
    connectionWith({ gateway: { baseUrl: "http://127.0.0.1:1" } }),
  ],
  ["a disabled Connection", connectionWith({ state: "disabled" })],
  ["a misspelled state", connectionWith({ state: "Enabled" })],
  ["another executor", connectionWith({ executor: "codex-cli" })],
  ["another name", connectionWith({ name: "other" })],
  ["an empty answer", () => ({})],
];

void test("refuses a Node unless its lab-stress Connection is the enabled one to this run's gateway", async () => {
  await Promise.all(
    wrongConnections.map(async ([label, connection]) => {
      const fake = fakeNodes({ connection });
      await assert.rejects(
        stressWith(fake, gitRoot()),
        /Connection lab-stress/u,
        label,
      );
      assert.equal(
        fake.calls.some((call) => call[1] === "create"),
        false,
        label,
      );
      assert.equal(await gatewayStatus(fake.urls.get("1")), "down", label);
    }),
  );
});

void test("compares a run with a stored baseline as trends, and only for the same workload", async () => {
  const root = gitRoot();
  const first = await stressWith(fakeNodes(), root);
  const baseline = join(first.directory, "snapshot.json");
  const second = await stressWith(fakeNodes(), root, {
    options: { ...defaults, baseline, inject: injected, turns: 5 },
  });
  assert.equal(second.failed, false);
  assert.equal(
    second.comparison?.find(({ metric }) => metric === "lab.stress.turn.ms")
      ?.verdict,
    "trend",
  );
  const other = fakeNodes();
  await assert.rejects(
    stressWith(other, root, {
      options: { ...defaults, baseline, inject: injected, turns: 4 },
    }),
    /workload/u,
  );
  assert.equal(
    other.calls.some((call) => call[0] === "login"),
    false,
  );
});
