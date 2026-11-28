import assert from "node:assert/strict";
import {
  existsSync,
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

import {
  clean,
  main,
  packageFolders,
  refusal,
  suite,
  timingFile,
  versions,
} from "./canary.mjs";
import { canaryStepNames } from "./canary-path.mjs";
import { run } from "./dx.mjs";
import { failedCanaries } from "./fixtures/failed-canaries.mjs";
import { newestCanaryReport, readJson, readReport } from "./report.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "dx-canary-"));
after(() => {
  rmSync(directory, { force: true, recursive: true });
});

const host = { manager: "running", status: "" };

void test("the command starts on a host whose user service manager answers, with a clean checkout", () => {
  assert.equal(refusal(host), undefined);
  assert.equal(refusal({ ...host, manager: "degraded" }), undefined);
});

void test("the command refuses a host where no user service manager answers (no answer at all where the host has none), says what it needs and never falls back to the in-process restart", () => {
  ["", "offline", "stopping"].forEach((manager) => {
    const refused = refusal({ ...host, manager });
    assert.match(refused ?? "", /No user service manager answers here/u);
    assert.match(refused ?? "", /systemctl --user is-system-running/u);
    assert.match(refused ?? "", /never falls back to the in-process restart/u);
  });
});

void test("the command refuses a checkout with uncommitted changes, tracked or not, and names them", () => {
  [" M package.json", "?? scripts/new.mjs"].forEach((status) => {
    const refused = refusal({ ...host, status });
    assert.match(refused ?? "", /uncommitted changes/u);
    assert.ok(refused?.includes(status));
  });
});

void test("the timing file the command writes is one the collector takes, and it fills metric 1 with the ship result of the same canary", () => {
  const commit = "a".repeat(40);
  const timing = join(directory, "canary-timing.json");
  writeFileSync(
    timing,
    JSON.stringify(
      timingFile({
        commit,
        load: { after: 2.5, before: 1.5 },
        startedAt: "2026-11-18T11:55:00.000Z",
        steps: canaryStepNames.map((name, index) => ({
          name,
          seconds: index + 0.125,
        })),
      }),
    ),
  );
  // prettier-ignore
  const collected = run(["collect", "--runs", join(here, "fixtures", "runs.json"), "--window=2026-11-11..2026-11-18", "--label=fixture", `--sha=${commit}`, "--canary-timing", timing, "--ship-result", join(here, "fixtures", "ship-result.json")]);
  assert.equal(collected.exitCode, 0, collected.output);
  const report = join(directory, "report.json");
  writeFileSync(report, collected.output);
  const checked = run(["check", report, "--require-measured"]);
  assert.equal(checked.exitCode, 0, checked.output);
  const { canary } = /** @type {{ canary: { version: string } }} */ (
    readJson(report)
  );
  assert.equal(canary.version, versions.canary);
});

void test("the upgrade suite has the case the command runs and reads the plan from the variable the command sets", () => {
  const source = readFileSync(
    join(here, "../../../services/node", suite.file),
    "utf8",
  );
  assert.ok(source.includes(`describePacked("${suite.case}"`));
  assert.ok(source.includes(`CANARY_PLAN_VARIABLE = "${suite.plan}"`));
});

const commit = "a".repeat(40);
const shipFixture = /** @type {object} */ (
  readJson(join(here, "fixtures", "ship-result.json"))
);
const { steps } =
  /** @type {{ steps: ReadonlyArray<{ name: string; seconds: number }> }} */ (
    readJson(join(here, "fixtures", "canary-timing.json"))
  );
let runs = 0;

/**
 * @typedef {Readonly<{ folder: string; ship: object | false; startedAt: string; suite: ReadonlyArray<string> }>} Stood
 * @typedef {import("./canary.mjs").Host} Host
 */

/**
 * A host that stands in for the build and the update: the build gives the
 * fixture's steps, and the update leaves the fixture's ship result with
 * `ship`'s changes (none for `false`) and says whether the suite failed.
 * @param {Stood} stood @param {Array<string>} printed
 * @returns {Host}
 */
const standIn = ({ folder, ship, startedAt, suite }, printed) => {
  const run_ = {
    evidence: join(directory, `evidence-${String(runs)}`),
    id: `c${String(runs)}`,
    runs: join(here, "fixtures", "runs.json"),
    scratch: join(directory, `scratch-${String(runs)}`),
    sha: commit,
    window: "2026-11-11..2026-11-18",
  };
  const print = (/** @type {unknown} */ line) => printed.push(String(line));
  return {
    accountUnits: () => "",
    // prettier-ignore
    build: () => Promise.resolve({ before: 1.5, canary: "", previous: "", startedAt, steps }),
    clean: () => [],
    folder,
    log: { error: print, info: print },
    prepare: () => run_,
    update: ({ evidence }) => {
      const result = JSON.stringify({ ...shipFixture, ...ship });
      if (ship !== false) {
        writeFileSync(join(evidence, "ship-result.json"), result);
      }
      return Promise.resolve(suite);
    },
  };
};

/**
 * Runs the command on a stand-in host. Gives the exit code, what the command
 * printed and the folder its report went to.
 * @param {Partial<Stood>} [stood]
 */
const command = async ({
  folder = join(directory, `reports-${String(runs)}`),
  ship = {},
  startedAt = "2026-11-18T11:55:00.000Z",
  suite = [],
} = {}) => {
  runs += 1;
  /** @type {Array<string>} */
  const printed = [];
  const exitCode = await main(
    [
      "--runs",
      join(here, "fixtures", "runs.json"),
      "--window",
      "2026-11-11..2026-11-18",
    ],
    standIn({ folder, ship, startedAt, suite }, printed),
  );
  const reports = existsSync(folder)
    ? readdirSync(folder).map((name) => join(folder, name))
    : [];
  return { exitCode, folder, printed: printed.join("\n"), reports };
};

/**
 * Runs `each` on one item after another, never two at once.
 * @template Item
 * @param {ReadonlyArray<Item>} items @param {(item: Item) => Promise<void>} each
 */
const inTurn = (items, each) =>
  items.reduce(
    (before, item) => before.then(() => each(item)),
    Promise.resolve(),
  );

void test("the command exits 0 on a canary that kept every Session and updated every Node, with its report written under its run's name", async () => {
  const { exitCode, folder, printed, reports } = await command();
  assert.equal(exitCode, 0, printed);
  assert.deepEqual(reports, [
    join(folder, "20261118T115500Z-aaaaaaaaaaaa.json"),
  ]);
});

void test("the command exits 1 on a dropped Session, a failed update and a rolled-back update, each after it wrote the report with the true numbers, and names the count; the single check exits 1 on that report and the folder check keeps it", async () => {
  await inTurn(Object.entries(failedCanaries), async ([name, failed]) => {
    const { exitCode, folder, printed, reports } = await command({
      ship: failed.ship,
    });
    assert.equal(exitCode, 1, name);
    const [report] = reports;
    assert.ok(report !== undefined && reports.length === 1, name);
    assert.ok(printed.endsWith(`${report} counts ${failed.counts}.`), printed);
    const single = run(["check", report, "--require-measured"]);
    assert.equal(single.exitCode, 1, name);
    assert.ok(single.output.endsWith(`counts ${failed.counts}.`), name);
    const record = run(["check", "--folder", folder]);
    assert.equal(record.exitCode, 0, record.output);
    assert.ok(record.output.endsWith(`it counts ${failed.counts}.`), name);
  });
});

void test("the command exits 1 when the suite failed for another reason, though the report counts nothing: it says so, and the report's label does", async () => {
  const failed = "the upgrade suite failed or met a signal; see suite.log";
  const { exitCode, folder, printed, reports } = await command({
    suite: [failed],
  });
  assert.equal(run(["check", "--folder", folder]).exitCode, 0);
  assert.equal(exitCode, 1);
  assert.ok(printed.endsWith(failed), printed);
  const [report] = reports;
  assert.ok(report !== undefined);
  assert.match(readReport(report).label, /; the upgrade suite failed$/u);
  assert.equal(run(["check", report, "--require-measured"]).exitCode, 0);
});

void test("the command exits 1 when a ship metric is unmeasured, with the report written: no ship result, or the in-process stand-in's; the folder check refuses both", async () => {
  /** @type {ReadonlyArray<object | false>} */
  const ships = [false, { install: { path: "in-process-restart" } }];
  await inTurn(ships, async (ship) => {
    const { exitCode, folder, printed, reports } = await command({ ship });
    assert.equal(exitCode, 1, printed);
    assert.equal(reports.length, 1);
    assert.match(
      printed,
      /names no canary .* and leaves mergeToCanary and updateFailures unmeasured\.$/u,
    );
    assert.equal(run(["check", "--folder", folder]).exitCode, 1);
  });
});

void test("two runs at one commit leave two reports, and a run never writes over a report: one that starts in the same second as another exits 1 and leaves the first as it was", async () => {
  const folder = join(directory, "two-runs");
  const first = await command({ folder });
  const second = await command({
    folder,
    ship: failedCanaries.dropped?.ship ?? {},
    startedAt: "2026-11-18T11:56:30.000Z",
  });
  assert.deepEqual(
    [first.exitCode, second.exitCode, second.reports.length],
    [0, 1, 2],
  );
  const [kept = "", newest = ""] = second.reports.toSorted();
  assert.equal(newestCanaryReport(kept), newest);
  const before = readFileSync(kept, "utf8");
  const again = await command({ folder, suite: ["the suite failed"] });
  assert.equal(again.exitCode, 1);
  assert.match(again.printed, /^the suite failed\nEEXIST/mu);
  assert.equal(again.reports.length, 2);
  assert.equal(readFileSync(kept, "utf8"), before);
});

void test("the command's exit code reaches the shell: a refused run ID exits 1 with the reason", () => {
  const refused = runCommand({
    arguments: [join(here, "canary.mjs"), "--clean", "../x"],
    command: process.execPath,
    cwd: here,
  });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /A run ID is a letter/u);
});

void test("the staged installs keep the package manager's configuration, store, cache and state in the run's scratch folder", () => {
  const scratch = "/tmp/mc-c12345";
  const folders = packageFolders(scratch);
  assert.deepEqual(Object.keys(folders), [
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
  ]);
  Object.values(folders).forEach((folder) => {
    assert.ok(folder.startsWith(`${scratch}/pnpm/`), folder);
  });
  assert.equal(new Set(Object.values(folders)).size, 4);
});

void test("cleaning takes a run ID and nothing that could name another folder or unit", () => {
  ["", "../x", "c1/../..", "C12345", "1abc", "c12345678", "c*"].forEach(
    (id) => {
      assert.throws(() => clean(id), /A run ID is a letter/u, id);
    },
  );
});
