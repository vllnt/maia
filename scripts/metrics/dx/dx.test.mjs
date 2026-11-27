import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    { reason: "not timed", status: "unmeasured" },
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
 * Writes the committed baseline with the given metrics unmeasured.
 * @param {string} name @param {ReadonlyArray<string>} unmeasured
 */
const reportWithout = (name, unmeasured) => {
  const report = readReport(baseline);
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

void test("check --require-measured passes when metrics 1 and 5 have numbers, whatever else is unmeasured", () => {
  assert.equal(run(["check", baseline, "--require-measured"]).exitCode, 0);
  const path = reportWithout("local-loop.json", ["localLoop"]);
  const result = run(["check", "--require-measured", path]);
  assert.equal(result.exitCode, 0, result.output);
});

/**
 * Collects the fixture runs, with the committed ship result changed by
 * `changes` when given and the timed runs of the local-canary path in
 * `canarySeconds`, and writes the report when the command passed.
 * @param {string} name @param {object} [changes] @param {ReadonlyArray<string>} [canarySeconds]
 */
const collectShip = (name, changes, canarySeconds = []) => {
  const result = join(directory, `ship-${name}`);
  const ship = /** @type {object} */ (readJson(shipFile));
  writeFileSync(result, JSON.stringify({ ...ship, ...changes }));
  const collected = run([
    "collect",
    "--runs",
    runsFile,
    ...(changes === undefined ? [] : ["--ship-result", result]),
    ...canarySeconds.map((seconds) => `--canary-seconds=${seconds}`),
    ...collectArguments,
  ]);
  const path = join(directory, `report-${name}`);
  if (collected.exitCode === 0) writeFileSync(path, collected.output);
  return { ...collected, path };
};

/** Three timed runs of the local-canary path; their median is 100 seconds. */
const canaryRuns = ["100", "110.5", "90"];

void test("collect without --ship-result and --canary-seconds leaves metrics 1 and 5 unmeasured, so check --require-measured exits 1", () => {
  const without = collectShip("without.json");
  assert.equal(without.exitCode, 0, without.output);
  const unmeasured = run(["check", without.path, "--require-measured"]);
  assert.equal(unmeasured.exitCode, 1);
  assert.match(unmeasured.output, /mergeToCanary and updateFailures/u);
});

void test("collect --ship-result alone fills metric 5 and leaves metric 1 unmeasured naming --canary-seconds, so check --require-measured exits 1", () => {
  const filled = collectShip("ship-alone.json", {});
  assert.equal(filled.exitCode, 0, filled.output);
  const { mergeToCanary, updateFailures, ...others } = readReport(
    filled.path,
  ).metrics;
  const plain = readReport(collectShip("plain.json").path).metrics;
  assert.deepEqual({ ...plain, ...others }, plain);
  assert.ok(updateFailures && "values" in updateFailures);
  assert.deepEqual(updateFailures.values, {
    failedOrRolledBack: 0,
    sessionsDropped: 0,
  });
  assert.equal(updateFailures.sha, "a".repeat(40));
  assert.match(updateFailures.command, /MAIA_NODE_SHIP_RESULT/u);
  assert.match(updateFailures.window, /12:00:00\.000Z on 2 local test/u);
  assert.ok(mergeToCanary && "reason" in mergeToCanary);
  assert.match(mergeToCanary.reason, /--canary-seconds/u);
  const check = run(["check", filled.path, "--require-measured"]);
  assert.equal(check.exitCode, 1);
  assert.match(check.output, /leaves mergeToCanary unmeasured/u);
});

void test("collect --ship-result with --canary-seconds records metric 1 as the median local-canary time plus the updater run, never the suite's build, and check --require-measured passes", () => {
  const filled = collectShip("both.json", {}, canaryRuns);
  assert.equal(filled.exitCode, 0, filled.output);
  const check = run(["check", filled.path, "--require-measured"]);
  assert.equal(check.exitCode, 0, check.output);
  const { mergeToCanary, updateFailures } = readReport(filled.path).metrics;
  assert.ok(mergeToCanary && "values" in mergeToCanary);
  // The median of 100 s and the 12.3 s updater run, in minutes, without the suite's 4.5 s build.
  assert.deepEqual(mergeToCanary.values, { median: 1.87 });
  assert.equal(mergeToCanary.sha, "a".repeat(40));
  assert.match(mergeToCanary.command, /^local-canary path .* installed/u);
  assert.match(mergeToCanary.command, /MAIA_NODE_SHIP_RESULT/u);
  assert.match(mergeToCanary.window, /100, 110\.5, 90/u);
  // The two 18 November reports name the builder at another path; the window says so.
  assert.match(
    mergeToCanary.window,
    /18 November reports name .*scripts\/release\/build-linux-process-host\.mjs/u,
  );
  assert.match(mergeToCanary.window, /12\.3 s/u);
  assert.match(mergeToCanary.window, /4\.5 s.*not in the number/u);
  assert.ok(updateFailures && "values" in updateFailures);
});

void test("collect --canary-seconds without a ship result leaves metric 1 unmeasured naming --ship-result, and metric 5 unmeasured", () => {
  const timed = collectShip("canary-alone.json", undefined, canaryRuns);
  assert.equal(timed.exitCode, 0, timed.output);
  const { mergeToCanary, updateFailures } = readReport(timed.path).metrics;
  assert.ok(mergeToCanary && "reason" in mergeToCanary);
  assert.match(mergeToCanary.reason, /--ship-result/u);
  assert.match(mergeToCanary.window, /100, 110\.5, 90/u);
  assert.ok(updateFailures && "reason" in updateFailures);
  const check = run(["check", timed.path, "--require-measured"]);
  assert.equal(check.exitCode, 1);
  assert.match(check.output, /mergeToCanary and updateFailures/u);
});

void test("collect counts each failed or rolled-back update and each dropped Session, and gives a canary that did not reach every Node no time even with --canary-seconds", () => {
  const partial = collectShip(
    "partial.json",
    {
      sessions: { after: 1, before: 2, dropped: 1 },
      updates: { failedOrRolledBack: 2, updated: 1 },
    },
    canaryRuns,
  );
  assert.equal(partial.exitCode, 0, partial.output);
  const { mergeToCanary, updateFailures } = readReport(partial.path).metrics;
  assert.ok(updateFailures && "values" in updateFailures);
  assert.deepEqual(updateFailures.values, {
    failedOrRolledBack: 2,
    sessionsDropped: 1,
  });
  assert.ok(mergeToCanary && "reason" in mergeToCanary);
  assert.match(mergeToCanary.reason, /1 of 2 Nodes/u);
  const check = run(["check", partial.path, "--require-measured"]);
  assert.equal(check.exitCode, 1);
  assert.match(check.output, /leaves mergeToCanary unmeasured/u);
});

void test("collect refuses a --canary-seconds value that is zero, negative or not a number", () => {
  ["0", "-5", "fast", ""].forEach((seconds) => {
    const result = collectShip(`bad-${seconds}.json`, {}, ["100", seconds]);
    assert.equal(result.exitCode, 1, seconds);
    assert.match(result.output, /Canary durations are positive seconds/u);
  });
});

void test("gate against the Phase 0 exit report never prints improved for metric 1: unmeasured from a ship result alone, compared like for like with --canary-seconds", () => {
  const row = /^mergeToCanary\.median\s+(\w+)\s+(.*)$/mu;
  const alone = collectShip("gate-alone.json", {});
  const dropped = run(["gate", alone.path, "--against", phaseExit]);
  assert.equal(dropped.exitCode, 1);
  assert.deepEqual(row.exec(dropped.output)?.slice(1), [
    "regressed",
    "1.87 -> unmeasured minutes",
  ]);
  const both = collectShip("gate-both.json", {}, canaryRuns);
  const gated = run(["gate", both.path, "--against", phaseExit]);
  assert.deepEqual(row.exec(gated.output)?.slice(1), [
    "same",
    "1.87 -> 1.87 minutes",
  ]);
});

/** @type {ReadonlyArray<[string, object, RegExp]>} */
const refusedShipResults = [
  ["schema", { schema: "maia.ship-result/v0" }, /maia\.ship-result\/v1/u],
  ["commit", { commit: "b".repeat(40) }, /commit is not --sha a{40}/u],
  ["dirty", { clean: false }, /uncommitted changes/u],
  ["one-node", { nodes: 1 }, /at least 2 Nodes/u],
  ["no-time", { seconds: { build: 4.5 } }, /seconds needs build and update/u],
  ["no-date", { recordedAt: "" }, /recordedAt/u],
  [
    "sum",
    { sessions: { after: 2, before: 2, dropped: 1 } },
    /dropped = before - after/u,
  ],
  [
    "idle-node",
    { sessions: { after: 1, before: 1, dropped: 0 } },
    /live Session before the update/u,
  ],
  ["no-updates", { updates: { updated: 2 } }, /updates needs/u],
];

void test("collect refuses a ship result that is not this commit's clean build on 2 Nodes with consistent counts, and one it cannot read", () => {
  refusedShipResults.forEach(([name, changes, problem]) => {
    const result = collectShip(`${name}.json`, changes);
    assert.equal(result.exitCode, 1, name);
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
