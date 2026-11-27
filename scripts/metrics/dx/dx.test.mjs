import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { readJson, readReport } from "./report.mjs";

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
 * @typedef {import("./report.mjs").Report} Report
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
    /left out: .*Build the web app/u,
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
];

void test("check refuses a canary without its kind, version, commit or the install path of its kind, and metrics 1 and 5 of another commit", () => {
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
    withMetric(report, "mergeToCanary", { values: { median: 0.5 } }),
  );
  assert.equal(fraction.required.exitCode, 0, fraction.required.output);
});

/** `check --require-measured` on every file of a folder of canary reports: the failures, each naming its report. @param {string} folder */
const uncheckedCanaryReports = (folder) =>
  (existsSync(folder) ? readdirSync(folder) : [])
    .map((name) => run(["check", join(folder, name), "--require-measured"]))
    .filter(({ exitCode }) => exitCode !== 0)
    .map(({ output }) => output);

void test("every canary report committed under reports/canary passes check --require-measured", () => {
  assert.deepEqual(uncheckedCanaryReports(canaryReports), []);
});

void test("the check of the canary reports folder fails naming each report that leaves a ship metric unmeasured or names no canary", () => {
  const folder = join(directory, "canary-reports");
  mkdirSync(folder);
  writeFileSync(join(folder, "good.json"), readFileSync(canary.path));
  assert.deepEqual(uncheckedCanaryReports(folder), []);
  writeFileSync(
    join(folder, "unmeasured.json"),
    readFileSync(reportWithout("folder.json", ["updateFailures"])),
  );
  writeFileSync(join(folder, "baseline.json"), readFileSync(baseline));
  const failures = uncheckedCanaryReports(folder);
  assert.equal(failures.length, 2);
  assert.match(failures.join("\n"), /baseline\.json names no canary/u);
  assert.match(
    failures.join("\n"),
    /unmeasured\.json leaves updateFailures unmeasured/u,
  );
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
  assert.match(check.output, /leaves mergeToCanary unmeasured/u);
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

void test("gate against the Phase 0 exit report never prints improved for metric 1: unmeasured from a ship result alone, compared like for like with the timing file", () => {
  const row = /^mergeToCanary\.median\s+(\w+)\s+(.*)$/mu;
  const alone = collectCanary("gate-alone.json", { timing: false });
  const dropped = run(["gate", alone.path, "--against", phaseExit]);
  assert.equal(dropped.exitCode, 1);
  assert.deepEqual(row.exec(dropped.output)?.slice(1), [
    "regressed",
    "1.87 -> unmeasured minutes",
  ]);
  const gated = run(["gate", canary.path, "--against", phaseExit]);
  assert.deepEqual(row.exec(gated.output)?.slice(1), [
    "same",
    "1.87 -> 1.87 minutes",
  ]);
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
    /more Nodes updated than there are Nodes/u,
  ],
  [
    "failed-over",
    { updates: { failedOrRolledBack: 3, updated: 2 } },
    /more updates failed or rolled back than there are Nodes/u,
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

void test("collect refuses a ship result that is not of the timed canary: another version, or one recorded before the canary's build started, as an earlier run's file is", () => {
  const other = collectCanary("other-canary.json", {
    timing: { version: "0.0.0-canary.3" },
  });
  assert.equal(other.exitCode, 1);
  assert.match(
    other.output,
    /of canary 0\.0\.0-canary\.2, the timing of 0\.0\.0-canary\.3/u,
  );
  const earlier = collectCanary("earlier-run.json", {
    ship: { recordedAt: "2026-11-18T11:54:59.000Z" },
  });
  assert.equal(earlier.exitCode, 1);
  assert.match(earlier.output, /recorded before this canary's build started/u);
  const same = collectCanary("same-instant.json", {
    ship: { recordedAt: "2026-11-18T11:55:00.000Z" },
  });
  assert.equal(same.exitCode, 0, same.output);
});
