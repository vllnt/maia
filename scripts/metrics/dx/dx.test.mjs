import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test, { after } from "node:test";
import { fileURLToPath, URL } from "node:url";

import { runCommand } from "../../lib/process.mjs";

import { run } from "./dx.mjs";
import { failedCanaries } from "./fixtures/failed-canaries.mjs";
import { canaryReportName, readJson, readReport } from "./report/report.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const entry = join(here, "dx.mjs");
const baseline = join(here, "reports", "2026-11-18-baseline.json");
const phaseExit = join(here, "reports", "2026-11-18-phase-0-exit.json");
const runsFile = join(here, "fixtures", "runs.json");
const shipFile = join(here, "fixtures", "ship-result.json");
const timingFile = join(here, "fixtures", "canary-timing.json");
const canaryReports = join(here, "reports", "canary");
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

/**
 * A `git log -z --format=%B` file of four squash commits, `lines` being the
 * Loop-Time lines of the first, third and fourth.
 * @param {string} name @param {ReadonlyArray<string>} lines
 */
const loopLog = (name, lines) => {
  const path = join(directory, `${name}.log`);
  writeFileSync(
    path,
    [
      `feat: a (#1)\n\nBody.\n\n${lines[0] ?? "Signed-off: none"}\n`,
      "fix: b (#2)\n\nNo gate time.\n",
      `docs: c (#3)\n\nGrowth-Accepted: +1: a line\n${lines[1] ?? ""}\n`,
      `chore: d (#4)\n\n${lines[2] ?? "Body."}\n`,
    ].join("\0"),
  );
  return path;
};

/** @param {ReadonlyArray<string>} options */
const collectWith = (options) =>
  run(["collect", "--runs", runsFile, ...collectArguments, ...options]);

void test("collect takes the local loop time from the median of the change sets' Loop-Time lines", () => {
  const recorded = loopLog("three", [
    "Loop-Time: 192 s",
    "Loop-Time: 181 s",
    "Loop-Time: 116 s",
  ]);
  const collected = collectWith([
    "--change-set=main a1..b2",
    "--loop-times",
    recorded,
  ]);
  assert.equal(collected.exitCode, 0, collected.output);
  const path = join(directory, "loop-times.json");
  writeFileSync(path, collected.output);
  const { localLoop } = readReport(path).metrics;
  assert.ok(localLoop && "values" in localLoop);
  assert.deepEqual(localLoop.values, { median: 181 });
  assert.equal(localLoop.command, "pnpm check:changed");
  assert.match(
    localLoop.window,
    /^main a1\.\.b2: the Loop-Time lines of 3 change sets; gate runs in seconds: 192, 181, 116$/u,
  );
});

void test("a phase exit whose change sets recorded no Loop-Time is refused naming the fix", () => {
  const none = collectWith([
    "--phase-exit",
    "--loop-times",
    loopLog("none", []),
  ]);
  assert.equal(none.exitCode, 0, none.output);
  const path = join(directory, "no-loop-time.json");
  writeFileSync(path, none.output);
  const refused = run(["gate", path, "--against", baseline]);
  assert.equal(refused.exitCode, 1);
  assert.match(
    refused.output,
    /- localLoop\.median is unmeasured in a phase-exit report: collect the report with --loop-times from git log/u,
  );
});

void test("collect refuses a Loop-Time line that is not whole seconds, and both loop time options", () => {
  const malformed = collectWith([
    "--loop-times",
    loopLog("malformed", ["Loop-Time: 3 minutes"]),
  ]);
  assert.equal(malformed.exitCode, 1);
  assert.match(malformed.output, /^Loop-Time: 3 minutes is not whole seconds/u);
  const both = collectWith([
    "--gate-seconds=181",
    "--loop-times",
    loopLog("both", ["Loop-Time: 181 s"]),
  ]);
  assert.equal(both.exitCode, 1);
  assert.match(
    both.output,
    /^Give --gate-seconds or --loop-times, not both\./u,
  );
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

/**
 * Gates a phase-exit report that follows the committed one: faster CI, and the
 * local loop metric as given.
 * @param {string} name @param {object} localLoop @param {object} [changes]
 */
const gateNextExit = (name, localLoop, changes = {}) => {
  const exit = readReport(phaseExit);
  const path = join(directory, name);
  const metrics = {
    ...exit.metrics,
    localLoop: { ...exit.metrics.localLoop, ...localLoop },
    prCiTime: { ...exit.metrics.prCiTime, values: { median: 5, p90: 9 } },
  };
  writeFileSync(path, JSON.stringify({ ...exit, ...changes, metrics }));
  return run(["gate", path, "--against", phaseExit]);
};

void test("the committed phase-exit report passes, and the next one keeps the loop time within 10% of its 181 s", () => {
  assert.equal(run(["gate", phaseExit, "--against", baseline]).exitCode, 0);
  const within = gateNextExit("199.json", { values: { median: 199 } });
  assert.equal(within.exitCode, 0, within.output);
  const slower = gateNextExit("200.json", { values: { median: 200 } });
  assert.equal(slower.exitCode, 1);
  assert.match(slower.output, /- localLoop\.median regressed/u);
});

void test("a phase-exit report with no loop time exits 1 naming it, even with an accepted exception", () => {
  const unrecorded = gateNextExit(
    "unrecorded.json",
    { reason: "not timed", status: "unmeasured", values: undefined },
    {
      acceptedExceptions: [
        { metric: "localLoop", reference: "https://example.test/issues/1" },
      ],
    },
  );
  assert.equal(unrecorded.exitCode, 1);
  assert.match(
    unrecorded.output,
    /- localLoop\.median is unmeasured in a phase-exit report/u,
  );
  assert.doesNotMatch(unrecorded.output, /- localLoop\.median regressed/u);
});

/**
 * @typedef {Readonly<{ after: object; before: object; node: string }>} Answer
 * @typedef {Readonly<{ install: Readonly<{ canary: string; reported: ReadonlyArray<Answer> }> }>} ShipFixture
 * @typedef {Readonly<{ steps: ReadonlyArray<Readonly<{ name: string; seconds: number }>> }>} TimingFixture
 * @typedef {import("./report/report.mjs").Report} Report
 */

/** The packed install of canary 0.0.0-canary.2 on 2 Nodes: 12.3 s for the updater run. */
const shipFixture = /** @type {ShipFixture} */ (readJson(shipFile));
/** The timing of the same canary: 8 steps, 99.9 s in all, started 5 minutes before the ship result. */
const timingFixture = /** @type {TimingFixture} */ (readJson(timingFile));

/**
 * Collects the fixture runs with the committed ship result and timing file,
 * each changed by its changes or left out when `false`, and writes the report
 * when the command passed.
 * @param {string} name @param {Readonly<{ ship?: object | false; timing?: object | false }>} [inputs]
 */
const collectCanary = (name, { ship = {}, timing = {} } = {}) => {
  /** @param {string} option @param {object} fixture @param {object | false} changes */
  const input = (option, fixture, changes) => {
    if (changes === false) return [];
    const path = join(directory, `${option}-${name}`);
    writeFileSync(path, JSON.stringify({ ...fixture, ...changes }));
    return [option, path];
  };
  const collected = run([
    "collect",
    "--runs",
    runsFile,
    ...input("--ship-result", shipFixture, ship),
    ...input("--canary-timing", timingFixture, timing),
    ...collectArguments,
  ]);
  const path = join(directory, `report-${name}`);
  if (collected.exitCode === 0) writeFileSync(path, collected.output);
  return { ...collected, path };
};

/** The canary report of the two fixtures: the one a recorded local canary gives. */
const canary = collectCanary("canary.json");

/**
 * Writes the canary report as `change` returns it, and checks it.
 * @param {string} name @param {(report: Report) => object} change
 */
const checkChanged = (name, change) => {
  const path = join(directory, `changed-${name}.json`);
  writeFileSync(path, JSON.stringify(change(readReport(canary.path))));
  return {
    path,
    plain: run(["check", path]),
    required: run(["check", path, "--require-measured"]),
  };
};

/** @param {Report} report @param {string} name @param {object} changes */
const withMetric = (report, name, changes) => ({
  ...report,
  metrics: {
    ...report.metrics,
    [name]: { ...report.metrics[name], ...changes },
  },
});

/**
 * Writes the canary report with the given metrics unmeasured.
 * @param {string} name @param {ReadonlyArray<string>} unmeasured
 */
const reportWithout = (name, unmeasured) => {
  const report = readReport(canary.path);
  const path = join(directory, name);
  const metrics = Object.fromEntries(
    Object.entries(report.metrics).map(([key, metric]) => {
      if (!unmeasured.includes(key)) return [key, metric];
      const { command, sha, unit, window } = metric;
      return [
        key,
        {
          command,
          reason: "not recorded",
          sha,
          status: "unmeasured",
          unit,
          window,
        },
      ];
    }),
  );
  writeFileSync(path, JSON.stringify({ ...report, metrics }));
  return path;
};

void test("check --require-measured exits 1 naming the canary report and each unmeasured ship metric", () => {
  /** @type {ReadonlyArray<[ReadonlyArray<string>, string | undefined]>} */
  const cases = [
    [["mergeToCanary"], "updateFailures"],
    [["updateFailures"], "mergeToCanary"],
    [["mergeToCanary", "updateFailures"], undefined],
  ];
  cases.forEach(([unmeasured, measured]) => {
    const path = reportWithout(`${unmeasured.join("-")}.json`, unmeasured);
    assert.equal(run(["check", path]).exitCode, 0);
    const result = run(["check", path, "--require-measured"]);
    assert.equal(result.exitCode, 1, unmeasured.join(" "));
    assert.ok(result.output.includes(path), result.output);
    unmeasured.forEach((metric) => {
      assert.ok(result.output.includes(metric), result.output);
    });
    if (measured !== undefined) {
      assert.ok(!result.output.includes(measured), result.output);
    }
  });
});

void test("collect with the ship result and the timing file of one canary writes a canary report: it names the canary, metric 1 is the timed steps plus the updater run, and check --require-measured passes whatever else is unmeasured", () => {
  assert.equal(canary.exitCode, 0, canary.output);
  const check = run(["check", canary.path, "--require-measured"]);
  assert.equal(check.exitCode, 0, check.output);
  const report = readReport(canary.path);
  assert.deepEqual(report.canary, {
    commit: "a".repeat(40),
    installPath: "packed-local-canary",
    kind: "local",
    version: "0.0.0-canary.2",
  });
  const { localLoop, mergeToCanary, updateFailures } = report.metrics;
  assert.ok(localLoop && "reason" in localLoop);
  assert.ok(mergeToCanary && "values" in mergeToCanary);
  // The 99.9 s of the steps and the 12.3 s updater run, in minutes.
  assert.deepEqual(mergeToCanary.values, { median: 1.87 });
  assert.equal(mergeToCanary.sha, "a".repeat(40));
  assert.match(mergeToCanary.command, /^pnpm metrics:canary /u);
  assert.match(mergeToCanary.command, /MAIA_NODE_SHIP_RESULT/u);
  assert.ok(updateFailures && "values" in updateFailures);
  assert.deepEqual(updateFailures.values, {
    failedOrRolledBack: 0,
    sessionsDropped: 0,
  });
  assert.match(updateFailures.window, /12:00:00\.000Z on 2 local test/u);
  assert.match(updateFailures.window, /from 0\.0\.0-canary\.1 to 0\.0\.0-/u);
});

void test("metric 1's window says what the number is, each timed step, the load, the updater run, what the release workflow has that it leaves out, and that both builds are one commit", () => {
  const { mergeToCanary } = readReport(canary.path).metrics;
  assert.ok(mergeToCanary);
  [
    /^Build start to packed canary installed on the test Nodes, each with a live Session, on one host; no merge, CI or registry time is in it; /u,
    /canary 0\.0\.0-canary\.2 built from 2026-11-18T11:55:00\.000Z in 99\.9 s/u,
    /1-minute load 1\.5 before and 2\.5 after/u,
    /left out: .*Pack the web app into a release file/u,
    /12\.3 s for the updater run/u,
    /the 0 s the suite took to build the process host are not in the number/u,
    /both builds hold the same code/u,
  ].forEach((part) => {
    assert.match(mergeToCanary.window, part);
  });
  timingFixture.steps.forEach(({ name, seconds }) => {
    assert.ok(mergeToCanary.window.includes(`${name} ${String(seconds)}`));
  });
});

void test("check --require-measured refuses a report that names no canary: the committed baseline, and a canary report without its canary", () => {
  const plain = run(["check", baseline, "--require-measured"]);
  assert.equal(plain.exitCode, 1);
  assert.match(plain.output, /names no canary/u);
  const { plain: valid, required } = checkChanged("no-canary", (report) => ({
    ...report,
    canary: undefined,
  }));
  assert.equal(valid.exitCode, 0, valid.output);
  assert.equal(required.exitCode, 1);
  assert.match(required.output, /names no canary \(kind, version, commit/u);
});

/** @type {ReadonlyArray<[string, (report: Report) => object, RegExp]>} */
const refusedCanaries = [
  [
    "kind",
    (report) => ({ ...report, canary: { ...report.canary, kind: "nightly" } }),
    /kind must be local or published/u,
  ],
  [
    "version",
    (report) => ({ ...report, canary: { ...report.canary, version: "0.0.0" } }),
    /version must be a canary version/u,
  ],
  [
    "commit",
    (report) => ({ ...report, canary: { ...report.canary, commit: "abc" } }),
    /commit must be a 40-character/u,
  ],
  [
    "stand-in",
    (report) => ({
      ...report,
      canary: { ...report.canary, installPath: "in-process-restart" },
    }),
    /installPath must be/u,
  ],
  [
    "other-kind",
    (report) => ({
      ...report,
      canary: { ...report.canary, kind: "published" },
    }),
    /installPath must be .* the one of its kind/u,
  ],
  ["empty", (report) => ({ ...report, canary: {} }), /kind must be/u],
  [
    "metric-1",
    (report) => withMetric(report, "mergeToCanary", { sha: "b".repeat(40) }),
    /mergeToCanary: its commit is not the canary's/u,
  ],
  [
    "metric-5",
    (report) => withMetric(report, "updateFailures", { sha: "b".repeat(40) }),
    /updateFailures: its commit is not the canary's/u,
  ],
  ...["flakyCiReruns", "localLoop", "prCiTime"].map(
    /** @returns {[string, (report: Report) => object, RegExp]} */
    (name) => [
      `metric-${name}`,
      (report) => withMetric(report, name, { sha: "b".repeat(40) }),
      new RegExp(`${name}: its commit is not the canary's`, "u"),
    ],
  ),
  [
    "published-by-hand",
    (report) => ({
      ...report,
      // prettier-ignore
      canary: { ...report.canary, installPath: "published-canary", kind: "published" },
    }),
    /version and installPath must be the ones the updater run/u,
  ],
  [
    "other-version",
    (report) => ({
      ...report,
      canary: { ...report.canary, version: "0.0.0-canary.7" },
    }),
    /version and installPath must be the ones the updater run/u,
  ],
  [
    "phase-exit",
    (report) => ({ ...report, phaseExit: true }),
    /a canary report is no phase exit, so phaseExit must be false/u,
  ],
];

void test("check refuses a canary without its kind, version, commit or the install path of its kind, a metric of another commit, a version or install path its updater run does not name, and a claim to be a phase exit", () => {
  refusedCanaries.forEach(([name, change, problem]) => {
    const { plain, required } = checkChanged(`canary-${name}`, change);
    assert.equal(plain.exitCode, 1, name);
    assert.match(plain.output, problem, name);
    assert.equal(required.exitCode, 1, name);
  });
});

/** @type {ReadonlyArray<[string, string, object]>} */
const refusedNumbers = [
  ["negative", "mergeToCanary", { values: { median: -1 } }],
  [
    "fraction",
    "updateFailures",
    { values: { failedOrRolledBack: 0.5, sessionsDropped: 0 } },
  ],
  ["fraction-runs", "flakyCiReruns", { values: { runs: 1.5 } }],
  [
    "both",
    "updateFailures",
    { reason: "not recorded", status: "unmeasured", values: {} },
  ],
  [
    "both-numbers",
    "updateFailures",
    { reason: "not recorded", status: "unmeasured" },
  ],
  ["reason", "mergeToCanary", { reason: "typed by hand" }],
  ["text", "mergeToCanary", { values: { median: "1.87" } }],
];

void test("check, with and without --require-measured, refuses a negative value, a fractional count, and a metric marked unmeasured that also holds values", () => {
  refusedNumbers.forEach(([name, metric, changes]) => {
    const { path, plain, required } = checkChanged(`number-${name}`, (report) =>
      withMetric(report, metric, changes),
    );
    [plain, required].forEach((result) => {
      assert.equal(result.exitCode, 1, name);
      assert.ok(result.output.includes(path), result.output);
      assert.match(
        result.output,
        new RegExp(`${metric}: needs .*never both`, "u"),
      );
    });
  });
  const fraction = checkChanged("number-minutes", (report) =>
    withMetric(report, "prCiTime", { values: { median: 0.5, p90: 0.5 } }),
  );
  assert.equal(fraction.required.exitCode, 0, fraction.required.output);
});

/** What a canary report's metric 1 must be: the minutes of the parts its window names. */
const notItsParts =
  /mergeToCanary: its number must be the minutes of the parts/u;

/** @type {ReadonlyArray<[string, (window: string) => object]>} */
const refusedTimes = [
  ["tiny", () => ({ values: { median: 0.001 } })],
  ["exponent", () => ({ values: { median: 1e1 } })],
  [
    "tiny-path",
    (window) => ({ window: window.replace(" in 99.9 s", " in 0.001 s") }),
  ],
  [
    "exponent-path",
    (window) => ({ window: window.replace(" in 99.9 s", " in 1e1 s") }),
  ],
  [
    "tiny-step",
    (window) => ({ window: window.replace("built 44,", "built 0.001,") }),
  ],
  [
    "exponent-update",
    (window) => ({ window: window.replace("12.3 s for", "1e1 s for") }),
  ],
  [
    "other-update",
    (window) => ({ window: window.replace("12.3 s for", "0.001 s for") }),
  ],
  ["no-parts", () => ({ window: "typed by hand" })],
];

void test("check refuses a canary report whose metric 1 is not the minutes of the parts its own window names: a tiny or exponent number, a path that takes less than its steps, a step or an updater run in other seconds", () => {
  refusedTimes.forEach(([name, change]) => {
    const { path, plain, required } = checkChanged(`time-${name}`, (report) =>
      withMetric(
        report,
        "mergeToCanary",
        change(report.metrics.mergeToCanary?.window ?? ""),
      ),
    );
    [plain, required].forEach((result) => {
      assert.equal(result.exitCode, 1, name);
      assert.ok(result.output.includes(path), result.output);
      assert.match(result.output, notItsParts, name);
    });
  });
});

void test("check refuses a canary report whose counts contradict each other: a time for metric 1, which only a canary that reached every Node has, with 1 or 2 failed or rolled-back updates", () => {
  [1, 2].forEach((failedOrRolledBack) => {
    const { plain, required } = checkChanged(
      `contradiction-${String(failedOrRolledBack)}`,
      (report) =>
        withMetric(report, "updateFailures", {
          values: { failedOrRolledBack, sessionsDropped: 0 },
        }),
    );
    [plain, required].forEach((result) => {
      assert.equal(result.exitCode, 1);
      assert.match(
        result.output,
        new RegExp(
          `failedOrRolledBack is ${String(failedOrRolledBack)}, yet mergeToCanary has a time`,
          "u",
        ),
      );
    });
  });
});

void test("check --require-measured exits 1 on the valid report of a canary that dropped a Session or whose update failed or rolled back, and names the count", () => {
  Object.entries(failedCanaries).forEach(([name, { counts, ship }]) => {
    const failed = collectCanary(`failed-${name}.json`, { ship });
    assert.equal(failed.exitCode, 0, failed.output);
    assert.equal(run(["check", failed.path]).exitCode, 0, name);
    const required = run(["check", failed.path, "--require-measured"]);
    assert.equal(required.exitCode, 1, name);
    assert.equal(
      required.output,
      `Canary report ${failed.path} counts ${counts}.`,
    );
  });
});

const commit = "a".repeat(40);

/**
 * Checks a new folder that holds the reports, in order, as runs of one
 * canary a minute apart.
 * @param {string} name @param {ReadonlyArray<string>} reports
 */
const checkFolder = (name, reports) => {
  const folder = join(directory, name);
  mkdirSync(folder);
  const paths = reports.map((path, index) => {
    const run_ = canaryReportName(
      `2026-11-18T11:5${String(index)}:00Z`,
      commit,
    );
    writeFileSync(join(folder, run_), readFileSync(path));
    return join(folder, run_);
  });
  return { folder, paths, ...run(["check", "--folder", folder]) };
};

void test("the check of the canary reports folder passes on the committed reports, and on no folder at all", () => {
  const committed = run(["check", "--folder", canaryReports]);
  assert.equal(committed.exitCode, 0, committed.output);
  const none = run(["check", "--folder", join(directory, "absent")]);
  assert.equal(none.exitCode, 0, none.output);
  assert.match(none.output, /^No canary report in /u);
});

void test("the check of the canary reports folder keeps the report of a failed canary as a record: it passes and prints what the newest run of the canary counts", () => {
  Object.entries(failedCanaries).forEach(([name, { counts, ship }]) => {
    const failed = collectCanary(`record-${name}.json`, { ship });
    const { exitCode, output, paths } = checkFolder(`records-${name}`, [
      canary.path,
      failed.path,
    ]);
    assert.equal(exitCode, 0, output);
    assert.equal(
      output,
      `${String(paths[1])}: the newest of 2 for its canary, the one that counts; it counts ${counts}.`,
    );
  });
  const { folder } = checkFolder("records-kept", [canary.path]);
  writeFileSync(join(folder, "README.md"), "Canary reports.\n");
  mkdirSync(join(folder, "older.json"));
  const kept = run(["check", "--folder", folder]);
  assert.match(kept.output, /the newest of 1 .* it counts no dropped Session/u);
});

const misnamedAs =
  "is not named <run start in UTC>Z-<first 12 characters of its canary's commit>.json.";
/** A run's name that carries another commit than the canary report's. */
const otherCommitRun = canaryReportName("2026-11-18T11:59:00Z", "b".repeat(40));

/**
 * Copies the canary report into `folder` under each name.
 * @param {string} folder @param {ReadonlyArray<string>} names
 */
const copies = (folder, names) =>
  names.map((name) => {
    writeFileSync(join(folder, name), readFileSync(canary.path));
    return join(folder, name);
  });

void test("the check of the canary reports folder fails naming each file that is no record of a canary: an unmeasured ship metric, the stand-in, no canary, an invalid report, a name of another shape and a run's name with another commit", () => {
  const standIn = collectCanary("folder-stand-in.json", {
    ship: { install: { path: "in-process-restart" } },
  });
  const { folder, paths } = checkFolder("no-records", [
    canary.path,
    reportWithout("folder-5.json", ["updateFailures"]),
    reportWithout("folder-1.json", ["mergeToCanary"]),
    standIn.path,
    baseline,
  ]);
  const misnamed = copies(folder, ["report.json", otherCommitRun]);
  writeFileSync(join(folder, "broken.json"), "{}");
  const checked = run(["check", "--folder", folder]);
  assert.equal(checked.exitCode, 1);
  const lines = checked.output.split("\n");
  const missing = [
    `${String(paths[1])} leaves updateFailures unmeasured.`,
    `${String(paths[2])} leaves mergeToCanary unmeasured.`,
    `${String(paths[3])} names no canary (kind, version, commit and install path) and leaves mergeToCanary and updateFailures unmeasured.`,
    `${String(paths[4])} names no canary (kind, version, commit and install path).`,
    `Invalid report ${join(folder, "broken.json")}:`,
    ...misnamed.map((path) => `${path} ${misnamedAs}`),
  ].filter((problem) => !lines.some((line) => line.endsWith(problem)));
  assert.deepEqual(missing, []);
  assert.ok(!lines.some((line) => line.includes(String(paths[0]))));
});

void test("the newest run of a canary is the report that counts: gate reads it in place of an earlier run of the same commit and says so, and the earlier report stays readable", () => {
  const dropped = collectCanary("newest-dropped.json", {
    ship: failedCanaries.dropped?.ship ?? {},
  });
  const row = /^updateFailures\.sessionsDropped\s+(\w+)\s+(.*)$/mu;
  /** @param {string} name @param {ReadonlyArray<string>} reports */
  const gateFirst = (name, reports) => {
    const { paths } = checkFolder(name, reports);
    const [earlier, newest] = paths.map(String);
    assert.equal(run(["check", earlier ?? ""]).exitCode, 0);
    const gated = run(["gate", earlier ?? "", "--against", phaseExit]);
    const note = `${String(earlier)} is an earlier run of its canary: ${String(newest)} counts.\n`;
    assert.ok(gated.output.startsWith(note), gated.output);
    const own = run(["gate", newest ?? "", "--against", phaseExit]);
    assert.doesNotMatch(own.output, /is an earlier run/u);
    return row.exec(gated.output)?.slice(1);
  };
  assert.deepEqual(gateFirst("newest-1", [canary.path, dropped.path]), [
    "regressed",
    "0 -> 1 count",
  ]);
  assert.deepEqual(gateFirst("newest-2", [dropped.path, canary.path]), [
    "same",
    "0 -> 0 count",
  ]);
  const { paths } = checkFolder("newest-3", [canary.path, dropped.path]);
  const against = run(["gate", phaseExit, "--against", String(paths[0])]);
  assert.match(against.output, /is an earlier run of its canary/u);
  assert.match(against.output, /sessionsDropped\s+improved\s+1 -> 0 count/u);
});

void test("collect without --ship-result and --canary-timing leaves metrics 1 and 5 unmeasured and names no canary, so check --require-measured exits 1", () => {
  const without = collectCanary("without.json", { ship: false, timing: false });
  assert.equal(without.exitCode, 0, without.output);
  assert.equal(readReport(without.path).canary, undefined);
  const unmeasured = run(["check", without.path, "--require-measured"]);
  assert.equal(unmeasured.exitCode, 1);
  assert.match(
    unmeasured.output,
    /names no canary .* and leaves mergeToCanary and updateFailures/u,
  );
});

void test("collect --ship-result alone fills metric 5 and leaves metric 1 unmeasured naming --canary-timing, so check --require-measured exits 1", () => {
  const filled = collectCanary("ship-alone.json", { timing: false });
  assert.equal(filled.exitCode, 0, filled.output);
  const { mergeToCanary, updateFailures, ...others } = readReport(
    filled.path,
  ).metrics;
  const plain = readReport(
    collectCanary("plain.json", { ship: false, timing: false }).path,
  ).metrics;
  assert.deepEqual({ ...plain, ...others }, plain);
  assert.ok(updateFailures && "values" in updateFailures);
  assert.equal(updateFailures.sha, "a".repeat(40));
  assert.ok(mergeToCanary && "reason" in mergeToCanary);
  assert.match(mergeToCanary.reason, /--canary-timing/u);
  const check = run(["check", filled.path, "--require-measured"]);
  assert.equal(check.exitCode, 1);
  assert.match(check.output, /leaves mergeToCanary unmeasured/u);
});

void test("collect --canary-timing without a ship result leaves metric 1 unmeasured naming --ship-result, and metric 5 unmeasured", () => {
  const timed = collectCanary("timing-alone.json", { ship: false });
  assert.equal(timed.exitCode, 0, timed.output);
  const { mergeToCanary, updateFailures } = readReport(timed.path).metrics;
  assert.ok(mergeToCanary && "reason" in mergeToCanary);
  assert.match(mergeToCanary.reason, /--ship-result/u);
  assert.match(mergeToCanary.window, /in 99\.9 s/u);
  assert.ok(updateFailures && "reason" in updateFailures);
  const check = run(["check", timed.path, "--require-measured"]);
  assert.equal(check.exitCode, 1);
  assert.match(check.output, /mergeToCanary and updateFailures/u);
});

void test("a ship result of the in-process restart never fills metric 1 or 5 and never makes a canary report, even with the timing file: check --require-measured exits 1", () => {
  const standIn = collectCanary("stand-in.json", {
    ship: { install: { path: "in-process-restart" } },
  });
  assert.equal(standIn.exitCode, 0, standIn.output);
  const report = readReport(standIn.path);
  assert.equal(report.canary, undefined);
  ["mergeToCanary", "updateFailures"].forEach((name) => {
    const metric = report.metrics[name];
    assert.ok(metric && "reason" in metric, name);
    assert.ok(!("values" in metric), name);
    assert.match(
      metric.reason,
      /in-process restart, a stand-in .* installs nothing/u,
    );
    assert.match(metric.window, /\(in-process-restart\), nothing installed/u);
  });
  const check = run(["check", standIn.path, "--require-measured"]);
  assert.equal(check.exitCode, 1);
  assert.match(
    check.output,
    /names no canary .* and leaves mergeToCanary and updateFailures unmeasured/u,
  );
});

const [first, second] = shipFixture.install.reported;
/** The second Node failed its update, answers at the previous version again and lost its Session. */
const partialShip = {
  install: {
    ...shipFixture.install,
    reported: [first, { ...second, after: second?.before }],
  },
  sessions: { after: 1, before: 2, dropped: 1 },
  updates: { failedOrRolledBack: 1, updated: 1 },
};

void test("collect counts each failed or rolled-back update and each dropped Session, and gives a canary that did not reach every Node no time even with its timing file", () => {
  const partial = collectCanary("partial.json", { ship: partialShip });
  assert.equal(partial.exitCode, 0, partial.output);
  const { mergeToCanary, updateFailures } = readReport(partial.path).metrics;
  assert.ok(updateFailures && "values" in updateFailures);
  assert.deepEqual(updateFailures.values, {
    failedOrRolledBack: 1,
    sessionsDropped: 1,
  });
  assert.ok(mergeToCanary && "reason" in mergeToCanary);
  assert.match(mergeToCanary.reason, /1 of 2 Nodes/u);
  const check = run(["check", partial.path, "--require-measured"]);
  assert.equal(check.exitCode, 1);
  assert.match(
    check.output,
    /counts 1 dropped Session and 1 failed or rolled-back update\.$/u,
  );
});

void test("collect no longer takes seconds typed by hand for metric 1, and refuses gate seconds that are not plain decimal numbers", () => {
  const typed = run([
    "collect",
    "--runs",
    runsFile,
    "--canary-seconds=100",
    ...collectArguments,
  ]);
  assert.equal(typed.exitCode, 1);
  assert.match(typed.output, /canary-seconds/u);
  /** @param {string} seconds */
  const gated = (seconds) =>
    run([
      "collect",
      "--runs",
      runsFile,
      `--gate-seconds=${seconds}`,
      "--change-set=docs",
      ...collectArguments,
    ]);
  ["0x10", "1e3", "0b11", " 5", "-5", "+5", "5.", "", "fast"].forEach(
    (seconds) => {
      const result = gated(seconds);
      assert.equal(result.exitCode, 1, seconds);
      assert.match(result.output, /Gate durations are positive seconds/u);
    },
  );
  assert.equal(gated("12.5").exitCode, 0);
});

/** The rows of a gate's output: each line that holds a verdict, as its key, verdict and change. @param {string} output */
const gateRows = (output) =>
  output
    .split("\n")
    .map((line) => /^(\S+)\s+(new|same|improved|regressed)\s+(.*)$/u.exec(line))
    .flatMap((row) => (row === null ? [] : [row.slice(1)]));

const notComparable =
  /^A canary report and a phase report are not comparable as wholes; the keys compared: /u;
const sharedSteps =
  "mergeToCanary.fiveSharedSteps (the minutes of the timed steps both hold: process host built; public packages built; version set in the manifests; tarballs packed and verified; tarballs installed and lifecycle run) and updateFailures.failedOrRolledBack and .sessionsDropped.";
const sameCounts = [
  ["updateFailures.failedOrRolledBack", "same", "0 -> 0 count"],
  ["updateFailures.sessionsDropped", "same", "0 -> 0 count"],
];

void test("gate of a canary report against the Phase 0 exit report says in its first line that the two are not comparable and which keys are, compares only the five shared steps of metric 1 and metric 5, and exits by them; no line says unmeasured", () => {
  const gated = run(["gate", canary.path, "--against", phaseExit]);
  assert.equal(gated.exitCode, 0, gated.output);
  const [first = ""] = gated.output.split("\n");
  assert.match(first, notComparable);
  assert.ok(first.endsWith(sharedSteps), first);
  // The five shared steps of the timing fixture take 3.4 + 44 + 0.5 + 13 + 27.5 = 88.4 s; the phase report's metric 1 is 1.87 minutes.
  assert.deepEqual(gateRows(gated.output), [
    ["mergeToCanary.fiveSharedSteps", "improved", "1.87 -> 1.47 minutes"],
    ...sameCounts,
  ]);
  assert.doesNotMatch(gated.output, /unmeasured/u);
  const back = run(["gate", phaseExit, "--against", canary.path]);
  assert.equal(back.exitCode, 1);
  assert.match(back.output.split("\n")[0] ?? "", notComparable);
  assert.deepEqual(gateRows(back.output), [
    ["mergeToCanary.fiveSharedSteps", "regressed", "1.47 -> 1.87 minutes"],
    ...sameCounts,
  ]);
  assert.ok(
    back.output.includes("\n- mergeToCanary.fiveSharedSteps regressed\n"),
    back.output,
  );
});

void test("gate of a canary report that timed no step against a phase report compares metric 5 alone and says why; it exits 1 on a dropped Session", () => {
  const alone = collectCanary("gate-alone.json", { timing: false });
  const gated = run(["gate", alone.path, "--against", phaseExit]);
  assert.equal(gated.exitCode, 0, gated.output);
  assert.match(
    gated.output.split("\n")[0] ?? "",
    /the keys compared: updateFailures\.failedOrRolledBack and \.sessionsDropped, because this canary report times no step\.$/u,
  );
  assert.deepEqual(gateRows(gated.output), sameCounts);
  assert.doesNotMatch(gated.output, /unmeasured/u);
  const dropped = collectCanary("gate-dropped.json", {
    ship: failedCanaries.dropped?.ship ?? {},
  });
  const failed = run(["gate", dropped.path, "--against", phaseExit]);
  assert.equal(failed.exitCode, 1);
  assert.ok(
    failed.output.endsWith("- updateFailures.sessionsDropped regressed"),
    failed.output,
  );
});

void test("gate of two phase reports, and of two canary reports, compares every number as before and prints no line about comparability", () => {
  const keys = [
    "flakyCiReruns.runs",
    "localLoop.median",
    "mergeToCanary.median",
    "prCiTime.median",
    "prCiTime.p90",
    "updateFailures.failedOrRolledBack",
    "updateFailures.sessionsDropped",
  ];
  [
    [phaseExit, baseline],
    [canary.path, canary.path],
  ].forEach(([report = "", against = ""]) => {
    const gated = run(["gate", report, "--against", against]);
    assert.doesNotMatch(gated.output, /comparable/u);
    assert.deepEqual(
      gateRows(gated.output).map(([key]) => key),
      keys,
    );
  });
});

/** @param {object} changes */
const install = (changes) => ({
  install: { ...shipFixture.install, ...changes },
});

/** @type {ReadonlyArray<[string, object, RegExp]>} */
const refusedShipResults = [
  ["schema", { schema: "maia.ship-result/v1" }, /maia\.ship-result\/v2/u],
  ["commit", { commit: "b".repeat(40) }, /commit is not --sha a{40}/u],
  ["dirty", { clean: false }, /uncommitted changes/u],
  ["one-node", { nodes: 1 }, /at least 2 Nodes/u],
  ["no-time", { seconds: { build: 4.5 } }, /seconds needs build, and update/u],
  ["zero-time", { seconds: { build: 4.5, update: 0 } }, /update above 0/u],
  ["text-time", { seconds: { build: 0, update: "12.3" } }, /update above 0/u],
  ["no-date", { recordedAt: "" }, /recordedAt must be a date and time/u],
  ["bad-date", { recordedAt: "yesterday" }, /recordedAt must be a date/u],
  [
    "sum",
    { sessions: { after: 2, before: 2, dropped: 1 } },
    /dropped = before - after/u,
  ],
  [
    "idle-node",
    { sessions: { after: 1, before: 1, dropped: 0 } },
    /one live Session before the update/u,
  ],
  ["no-updates", { updates: { updated: 2 } }, /updates needs/u],
  [
    "updated-over",
    { updates: { failedOrRolledBack: 0, updated: 3 } },
    /updated and failedOrRolledBack count more Nodes than there are/u,
  ],
  [
    "failed-over",
    { updates: { failedOrRolledBack: 3, updated: 0 } },
    /updated and failedOrRolledBack count more Nodes than there are/u,
  ],
  [
    "one-failed-of-two-updated",
    { updates: { failedOrRolledBack: 1, updated: 2 } },
    /updated and failedOrRolledBack count more Nodes than there are/u,
  ],
  [
    "two-failed-of-two-updated",
    { updates: { failedOrRolledBack: 2, updated: 2 } },
    /updated and failedOrRolledBack count more Nodes than there are/u,
  ],
  ["text-count", { nodes: "2" }, /at least 2 Nodes/u],
  ["no-install", { install: undefined }, /install\.path must be packed-/u],
  ["by-hand", install({ path: "by-hand" }), /install\.path must be packed-/u],
  ["no-canary", install({ canary: "0.0.0" }), /two canary versions/u],
  [
    "same-version",
    install({ previous: "0.0.0-canary.2" }),
    /two canary versions/u,
  ],
  ["no-limit", install({ limit: "" }), /install\.limit is missing/u],
  [
    "one-answer",
    install({ reported: [first] }),
    /what each Node answered before the update/u,
  ],
  [
    "never-previous",
    install({ reported: [first, { ...second, before: second?.after }] }),
    /at the previous version/u,
  ],
  [
    "not-reached",
    install({ reported: [first, { ...second, after: second?.before }] }),
    /not the number of Nodes that answered at the canary's version/u,
  ],
  [
    "no-answer",
    install({ reported: [first, { ...second, after: undefined }] }),
    /not the number of Nodes that answered at the canary's version/u,
  ],
  [
    "same-process",
    install({
      reported: [
        first,
        { ...second, after: { ...second?.after, instanceId: "instance_b1" } },
      ],
    }),
    /from a new process/u,
  ],
  [
    "node-twice",
    install({ reported: [first, { ...second, node: first?.node }] }),
    /install\.reported names a Node more than once/u,
  ],
  [
    "no-instance",
    install({
      reported: shipFixture.install.reported.map((answer) => ({
        ...answer,
        after: { version: shipFixture.install.canary },
      })),
    }),
    /needs the instance ID of the process behind every answer after the update/u,
  ],
  [
    "failed-no-instance",
    {
      ...install({
        // prettier-ignore
        reported: [first, { ...second, after: { version: "0.0.0-canary.1" } }],
      }),
      updates: { failedOrRolledBack: 1, updated: 1 },
    },
    /needs the instance ID of the process behind every answer after the update/u,
  ],
];

void test("collect refuses a ship result that is not this commit's clean build on 2 Nodes with possible counts, a named install path and what each Node answered, and one it cannot read", () => {
  refusedShipResults.forEach(([name, changes, problem]) => {
    const result = collectCanary(`${name}.json`, { ship: changes });
    assert.equal(result.exitCode, 1, name);
    assert.match(result.output, /Invalid ship result/u, name);
    assert.match(result.output, problem, name);
  });
  const absent = run([
    "collect",
    "--runs",
    runsFile,
    "--ship-result",
    join(directory, "absent.json"),
    ...collectArguments,
  ]);
  assert.equal(absent.exitCode, 1);
  assert.match(absent.output, /Cannot read/u);
});

const { steps } = timingFixture;

/** @type {ReadonlyArray<[string, object, RegExp]>} */
const refusedTimings = [
  ["schema", { schema: "maia.canary-timing/v0" }, /maia\.canary-timing\/v1/u],
  ["kind", { kind: "published" }, /kind must be local/u],
  ["commit", { commit: "b".repeat(40) }, /commit is not --sha a{40}/u],
  ["no-commit", { commit: undefined }, /commit is not --sha/u],
  ["version", { version: "0.0.0-canary.0" }, /version must be a canary/u],
  ["no-date", { startedAt: undefined }, /startedAt must be a date and time/u],
  ["no-steps", { steps: undefined }, /steps must be, in order/u],
  ["step-missing", { steps: steps.slice(1) }, /steps must be, in order/u],
  ["step-order", { steps: steps.toReversed() }, /steps must be, in order/u],
  [
    "step-zero",
    { steps: steps.map((step) => ({ ...step, seconds: 0 })) },
    /each with seconds above 0/u,
  ],
  ["total", { seconds: 60 }, /seconds must be the sum of the steps/u],
  [
    "tiny-total",
    {
      seconds: 0.001,
      steps: steps.map((step) => ({ ...step, seconds: 0.005 })),
    },
    /seconds must be the sum of the steps/u,
  ],
  ["near-total", { seconds: 99.94 }, /seconds must be the sum of the steps/u],
  ["no-total", { seconds: undefined }, /seconds must be the sum/u],
  ["load", { load: { before: 1.5 } }, /load needs before and after/u],
];

void test("collect refuses a timing file of another commit, without its fields, or whose steps are not the local-canary path's, and one it cannot read", () => {
  refusedTimings.forEach(([name, changes, problem]) => {
    const result = collectCanary(`timing-${name}.json`, { timing: changes });
    assert.equal(result.exitCode, 1, name);
    assert.match(result.output, /Invalid canary timing/u, name);
    assert.match(result.output, problem, name);
  });
  const absent = run([
    "collect",
    "--runs",
    runsFile,
    "--canary-timing",
    join(directory, "absent.json"),
    ...collectArguments,
  ]);
  assert.equal(absent.exitCode, 1);
  assert.match(absent.output, /Cannot read/u);
});

void test("collect refuses a ship result that is not of the timed canary: another version, or one recorded before the canary's build and its own updater run could have ended, as an earlier run's file is", () => {
  const other = collectCanary("other-canary.json", {
    timing: { version: "0.0.0-canary.3" },
  });
  assert.equal(other.exitCode, 1);
  assert.match(
    other.output,
    /of canary 0\.0\.0-canary\.2, the timing of 0\.0\.0-canary\.3/u,
  );
  // The build started at 11:55:00 and took 99.9 s, the updater run 12.3 s: both end at 11:56:52.2.
  ["11:54:59.000", "11:55:01.000", "11:56:52.199"].forEach((time) => {
    const earlier = collectCanary(`earlier-run-${time}.json`, {
      ship: { recordedAt: `2026-11-18T${time}Z` },
    });
    assert.equal(earlier.exitCode, 1, time);
    assert.match(earlier.output, /Invalid ship result/u);
    assert.match(
      earlier.output,
      /recorded before this canary's build and its own updater run could have ended/u,
    );
  });
  const same = collectCanary("same-instant.json", {
    ship: { recordedAt: "2026-11-18T11:56:52.200Z" },
  });
  assert.equal(same.exitCode, 0, same.output);
});

/** @type {ReadonlyArray<[string, (report: Report) => object, RegExp]>} */
const refusedOrders = [
  [
    "run-before-build-ended",
    (report) => ({
      ...report,
      metrics: Object.fromEntries(
        Object.entries(report.metrics).map(([name, metric]) => [
          name,
          {
            ...metric,
            window: metric.window.replaceAll(
              "recorded 2026-11-18T12:00:00.000Z",
              "recorded 2026-11-18T11:55:01.000Z",
            ),
          },
        ]),
      ),
    }),
    /mergeToCanary: its updater run is recorded before the canary's build and that run could have ended/u,
  ],
  [
    "recorded-before-its-run",
    (report) => ({ ...report, recordedOn: "2026-11-17" }),
    /recordedOn must be a day \(YYYY-MM-DD\) no earlier than the updater run/u,
  ],
  [
    "recorded-on-no-day",
    (report) => ({ ...report, recordedOn: "the day after" }),
    /recordedOn must be a day/u,
  ],
];

void test("check refuses a canary report whose times are out of order: an updater run recorded before the build and that run could have ended, and a report recorded before the day of its updater run; collect refuses a ship result of a later day than the report's", () => {
  refusedOrders.forEach(([name, change, problem]) => {
    const { plain, required } = checkChanged(`order-${name}`, change);
    assert.equal(plain.exitCode, 1, name);
    assert.match(plain.output, problem, name);
    assert.equal(required.exitCode, 1, name);
  });
  const later = checkChanged("order-later-day", (report) => ({
    ...report,
    recordedOn: "2026-11-19",
  }));
  assert.equal(later.required.exitCode, 0, later.required.output);
  const ahead = collectCanary("ship-a-year-ahead.json", {
    ship: { recordedAt: "2027-11-18T12:00:00.000Z" },
  });
  assert.equal(ahead.exitCode, 1);
  assert.match(ahead.output, /recordedOn must be a day/u);
});

/** @type {ReadonlyArray<[string, (report: Report) => object, string]>} */
const unknownKeys = [
  ["top", (report) => ({ ...report, note: "typed by hand" }), "note"],
  [
    "canary",
    (report) => ({ ...report, canary: { ...report.canary, host: "one" } }),
    "canary.host",
  ],
  [
    "metrics",
    (report) => withMetric(report, "sixth", { unit: "count" }),
    "metrics.sixth",
  ],
  [
    "metric",
    (report) => withMetric(report, "prCiTime", { runs: 3 }),
    "metrics.prCiTime.runs",
  ],
  [
    "values",
    (report) =>
      withMetric(report, "updateFailures", {
        values: { extra: 1, failedOrRolledBack: 0, sessionsDropped: 0 },
      }),
    "metrics.updateFailures.values.extra",
  ],
  [
    "exception",
    (report) => ({
      ...report,
      // prettier-ignore
      acceptedExceptions: [{ by: "nobody", metric: "prCiTime", reference: "D-1" }],
    }),
    "acceptedExceptions.0.by",
  ],
];

void test("check refuses a report that holds a key no report has, and names it: at the top, in the canary, among the metrics, in a metric, in its values and in an accepted exception", () => {
  unknownKeys.forEach(([name, change, key]) => {
    const { plain, required } = checkChanged(`key-${name}`, change);
    [plain, required].forEach((result) => {
      assert.equal(result.exitCode, 1, name);
      assert.ok(
        result.output.includes(`- holds a key no report has: ${key}\n`) ||
          result.output.endsWith(`- holds a key no report has: ${key}`),
        result.output,
      );
    });
  });
  const phase = join(directory, "phase-with-a-key.json");
  // prettier-ignore
  writeFileSync(phase, JSON.stringify({ ...readReport(phaseExit), reviewedBy: "nobody" }));
  assert.match(run(["check", phase]).output, /no report has: reviewedBy$/u);
});

void test("a recorded file holds each number as JSON writes it: check and collect refuse a report, a ship result and a timing file with a number in another form (an exponent, -0, a trailing zero), and name it", () => {
  /** @param {string} name @param {string} from @param {readonly [string, string]} change */
  const rewritten = (name, from, [find, put]) => {
    const text = readFileSync(from, "utf8");
    assert.ok(text.includes(find), find);
    const path = join(directory, `number-form-${name}.json`);
    writeFileSync(path, text.replace(find, put));
    return path;
  };
  // prettier-ignore
  const report = rewritten("report", canary.path, ['"sessionsDropped": 0', '"sessionsDropped": -0']);
  const checked = run(["check", report]);
  assert.equal(checked.exitCode, 1);
  assert.match(
    checked.output,
    /Cannot read .*the number -0 of sessionsDropped is not written as 0/u,
  );
  // prettier-ignore
  const ship = rewritten("ship", shipFile, ['"update": 12.3', '"update": 1.23e1']);
  // prettier-ignore
  const timing = rewritten("timing", timingFile, ['"seconds": 99.9', '"seconds": 99.90']);
  /** @type {ReadonlyArray<[string, string, RegExp]>} */
  const inputs = [
    [ship, timingFile, /the number 1\.23e1 of update is not written as 12\.3/u],
    [shipFile, timing, /the number 99\.90 of seconds is not written as 99\.9/u],
  ];
  inputs.forEach(([shipResult, canaryTiming, problem]) => {
    // prettier-ignore
    const collected = run(["collect", "--runs", runsFile, "--ship-result", shipResult, "--canary-timing", canaryTiming, ...collectArguments]);
    assert.equal(collected.exitCode, 1);
    assert.match(collected.output, problem);
  });
});
