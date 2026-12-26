import assert from "node:assert/strict";
import console from "node:console";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import { planGate, runSteps } from "../gate/check-changed.mjs";

/**
 * A stand-in for turbo 2.11 as measured. `--dry=json` plans three tasks and
 * lists a script a package lacks as `<NONEXISTENT>`, which the run never
 * counts. With `--summarize` it writes its run summary to `.turbo/runs` and
 * prints the path on stdout, also when a SIGTERM stops it, and it then exits
 * 0. The summary counts cache hits apart from `success`. Under `FORCE_COLOR`
 * it prints the line in bold, and it prints the real path of its directory.
 */
const fakeTurbo = `#!/usr/bin/env node
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
const mode = process.env.FAKE_TURBO_MODE ?? "";
const task = (taskId, command) => ({ command, package: taskId.split("#")[0], task: taskId.split("#")[1], taskId });
const dry = process.argv.indexOf("--dry=json");
const marker = process.argv.indexOf("--");
if (dry !== -1 && (marker === -1 || dry < marker)) {
  if (mode === "unplanned") process.exit(1);
  const tasks = [task("a#lint", "eslint ."), task("a#test", "node --test"), task("b#build", "tsc -b"), task("c#build", "<NONEXISTENT>")];
  process.stdout.write(JSON.stringify({ id: "dry", tasks, turboVersion: "2.11.13" }));
  process.exit(0);
}
const executions = {
  between: { attempted: 2, cached: 0, failed: 0, success: 2 },
  colored: { attempted: 3, cached: 2, failed: 0, success: 1 },
  complete: { attempted: 3, cached: 2, failed: 0, success: 1 },
  decoy: { attempted: 3, cached: 0, failed: 0, success: 2 },
  elsewhere: { attempted: 3, cached: 0, failed: 0, success: 3 },
  exited: { attempted: 3, cached: 0, failed: 0, success: 3 },
  failed: { attempted: 3, cached: 1, failed: 1, success: 2 },
  signal: { attempted: 3, cached: 0, failed: 0, success: 2 },
  silent: { attempted: 3, cached: 0, failed: 0, success: 3 },
  symlink: { attempted: 3, cached: 0, failed: 0, success: 3 },
  unplanned: { attempted: 3, cached: 0, failed: 0, success: 3 },
};
const esc = String.fromCharCode(27);
const summarize = () => {
  if (!process.argv.includes("--summarize")) return;
  const outside = mode === "elsewhere" || mode === "symlink";
  const written = outside ? resolve("outside.json") : resolve(".turbo/runs/" + String(process.pid) + ".json");
  mkdirSync(".turbo/runs", { recursive: true });
  writeFileSync(written, JSON.stringify({ execution: { ...executions[mode], exitCode: 0 } }));
  const path = mode === "symlink" ? resolve(".turbo/runs/sym.json") : written;
  if (mode === "symlink") symlinkSync(written, path);
  if (mode === "decoy") console.log("Summary:    " + resolve(".turbo/runs/other.json"));
  const line = "  Summary:    " + path;
  if (mode === "colored" || mode === "decoy") console.log(esc + "[1m" + line.trim() + esc + "[0m");
  else if (mode !== "silent") console.log(line);
  if (mode === "exited") process.exit(1);
};
if (mode === "signal" || mode === "between") {
  process.on("SIGTERM", () => {
    console.log("Shutting down Turborepo tasks...");
    summarize();
    process.exit(0);
  });
  process.kill(process.pid, "SIGTERM");
  setInterval(() => {}, 1000);
} else if (mode in executions) {
  summarize();
}
`;

/**
 * The gate's own packages step for `scope`.
 * @param {import("../change-scope.mjs").ChangeScope} scope
 */
const packagesStep = (scope) => {
  const step = planGate({
    base: "origin/main",
    changedPaths: [],
    environment: {},
    root: repositoryRoot,
    scope,
  }).find(({ name }) => name.startsWith("packages:"));
  assert.ok(step);
  return step;
};

/** @param {import("node:test").TestContext} context */
const scratchTurbo = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-turbo-run-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const turbo = join(root, "turbo.mjs");
  writeFileSync(turbo, fakeTurbo);
  chmodSync(turbo, 0o755);
  return { root, turbo };
};

/**
 * A scratch root with the fake turbo, and the gate's packages step pointed
 * at it in `mode`, run from a symlink to the root when `linked`, with
 * `extra` arguments; `errors` reads what the gate printed as errors.
 * @param {import("node:test").TestContext} context @param {string} mode
 * @param {Readonly<{ extra?: ReadonlyArray<string>; linked?: boolean }>} [options]
 */
const packagesRun = (context, mode, { extra = [], linked = false } = {}) => {
  const { root, turbo } = scratchTurbo(context);
  const from = linked ? join(root, "link") : root;
  if (linked) symlinkSync(root, from);
  const step = packagesStep({
    kind: "packages",
    names: ["@maiaos/cli"],
    reason: "cli",
  });
  const errors = context.mock.method(console, "error", context.mock.fn());
  context.mock.method(console, "info", context.mock.fn());
  const environment = { ["FAKE_TURBO_MODE"]: mode };
  return {
    errors: () =>
      errors.mock.calls.map(({ arguments: [line] }) => String(line)),
    root,
    run: () =>
      runSteps(
        [
          {
            ...step,
            arguments: [...step.arguments, ...extra],
            command: turbo,
            environment,
          },
        ],
        from,
      ),
  };
};

void test("the packages step asks turbo for a run summary", () => {
  const step = packagesStep({ kind: "all", reason: "turbo.json" });
  assert.ok(step.arguments.includes("--summarize"));
  assert.equal(step.turboRun, true);
});

void test("a turbo run a SIGTERM stops fails the packages step, though turbo exits 0", (context) => {
  const signalled = packagesRun(context, "signal");
  assert.equal(signalled.run(), 1);
  assert.match(signalled.errors()[0] ?? "", /finished 2 of 3 planned task/u);
  const between = packagesRun(context, "between");
  assert.equal(between.run(), 1, "stopped between tasks");
  assert.match(between.errors()[0] ?? "", /finished 2 of 3 planned task/u);
});

void test("passes a run whose summary shows every planned task run or cached, and removes the summary", (context) => {
  const complete = packagesRun(context, "complete");
  assert.equal(
    complete.run(),
    0,
    "a <NONEXISTENT> task in the plan never runs",
  );
  assert.deepEqual(readdirSync(join(complete.root, ".turbo", "runs")), []);
});

void test("judges the summary the run reported and leaves other runs' summaries", (context) => {
  const signalled = packagesRun(context, "signal");
  const runs = join(signalled.root, ".turbo", "runs");
  mkdirSync(runs, { recursive: true });
  const other = join(runs, "other.json");
  writeFileSync(
    other,
    JSON.stringify({
      execution: { attempted: 4, cached: 0, failed: 0, success: 4 },
    }),
  );
  const later = new Date(Date.now() + 3_600_000);
  utimesSync(other, later, later);
  assert.equal(signalled.run(), 1, "a newer summary from another run");
  assert.match(signalled.errors()[0] ?? "", /finished 2 of 3 planned task/u);
  assert.deepEqual(readdirSync(runs), ["other.json"]);
});

void test("fails a run that reports no summary in .turbo/runs, or a failed task", (context) => {
  const silent = packagesRun(context, "silent");
  assert.equal(silent.run(), 1, "no Summary line");
  assert.match(silent.errors()[0] ?? "", /no readable run summary/u);
  const elsewhere = packagesRun(context, "elsewhere");
  assert.equal(elsewhere.run(), 1, "a summary outside .turbo/runs");
  assert.match(elsewhere.errors()[0] ?? "", /no readable run summary/u);
  assert.ok(existsSync(join(elsewhere.root, "outside.json")), "kept");
  const failed = packagesRun(context, "failed");
  assert.equal(failed.run(), 1);
  assert.match(failed.errors()[0] ?? "", /3 of 3 planned task\(s\), 1 failed/u);
  const exited = packagesRun(context, "exited");
  assert.equal(exited.run(), 1, "turbo exited 1");
  assert.deepEqual(readdirSync(join(exited.root, ".turbo", "runs")), []);
});

void test("fails a run whose tasks turbo cannot plan", (context) => {
  const unplanned = packagesRun(context, "unplanned");
  assert.equal(unplanned.run(), 1);
  assert.match(unplanned.errors()[0] ?? "", /could not list the tasks/u);
});

void test("reads a summary line that FORCE_COLOR wraps in escapes", (context) => {
  const colored = packagesRun(context, "colored");
  assert.equal(colored.run(), 0);
  assert.deepEqual(readdirSync(join(colored.root, ".turbo", "runs")), []);
});

void test("passes a run from a symlinked checkout, as turbo prints real paths", (context) => {
  const linked = packagesRun(context, "complete", { linked: true });
  assert.equal(linked.run(), 0);
  assert.deepEqual(readdirSync(join(linked.root, ".turbo", "runs")), []);
});

void test("lists the plan with --dry=json before turbo's -- marker", (context) => {
  const passed = packagesRun(context, "complete", { extra: ["--", "-x"] });
  assert.equal(passed.run(), 0);
});

void test("judges turbo's own summary line, not an earlier line a task printed", (context) => {
  const decoy = packagesRun(context, "decoy");
  const runs = join(decoy.root, ".turbo", "runs");
  mkdirSync(runs, { recursive: true });
  writeFileSync(
    join(runs, "other.json"),
    JSON.stringify({
      execution: { attempted: 3, cached: 0, failed: 0, success: 3 },
    }),
  );
  assert.equal(decoy.run(), 1);
  assert.match(decoy.errors()[0] ?? "", /finished 2 of 3 planned task/u);
  assert.deepEqual(readdirSync(runs), ["other.json"]);
});

void test("refuses a summary in .turbo/runs that links outside it", (context) => {
  const linked = packagesRun(context, "symlink");
  assert.equal(linked.run(), 1);
  assert.match(linked.errors()[0] ?? "", /no readable run summary/u);
  assert.ok(existsSync(join(linked.root, "outside.json")), "kept");
});
