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
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import { planGate, runSteps } from "./check-changed.mjs";

/**
 * A stand-in for turbo 2.11 as measured. `--dry=json` plans three tasks and
 * lists a script a package lacks as `<NONEXISTENT>`, which the run never
 * counts. With `--summarize` it writes its run summary to `.turbo/runs` and
 * prints the path on stdout, also when a SIGTERM stops it, and it then exits
 * 0. The summary counts cache hits apart from `success`.
 */
const fakeTurbo = `#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
const mode = process.env.FAKE_TURBO_MODE ?? "";
const task = (taskId, command) => ({ command, package: taskId.split("#")[0], task: taskId.split("#")[1], taskId });
if (process.argv.includes("--dry=json")) {
  if (mode === "unplanned") process.exit(1);
  const tasks = [task("a#lint", "eslint ."), task("a#test", "node --test"), task("b#build", "tsc -b"), task("c#build", "<NONEXISTENT>")];
  process.stdout.write(JSON.stringify({ id: "dry", tasks, turboVersion: "2.11.13" }));
  process.exit(0);
}
const executions = {
  between: { attempted: 2, cached: 0, failed: 0, success: 2 },
  complete: { attempted: 3, cached: 2, failed: 0, success: 1 },
  elsewhere: { attempted: 3, cached: 0, failed: 0, success: 3 },
  failed: { attempted: 3, cached: 0, failed: 1, success: 2 },
  signal: { attempted: 3, cached: 0, failed: 0, success: 2 },
  silent: { attempted: 3, cached: 0, failed: 0, success: 3 },
  unplanned: { attempted: 3, cached: 0, failed: 0, success: 3 },
};
const summarize = () => {
  if (!process.argv.includes("--summarize")) return;
  const path = mode === "elsewhere" ? resolve("outside.json") : resolve(".turbo/runs/" + String(process.pid) + ".json");
  mkdirSync(".turbo/runs", { recursive: true });
  writeFileSync(path, JSON.stringify({ execution: { ...executions[mode], exitCode: 0 } }));
  if (mode !== "silent") console.log("  Summary:    " + path);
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
 * @param {import("./change-scope.mjs").ChangeScope} scope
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
 * at it in `mode`; `errors` reads what the gate printed as errors.
 * @param {import("node:test").TestContext} context @param {string} mode
 */
const packagesRun = (context, mode) => {
  const { root, turbo } = scratchTurbo(context);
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
    run: () => runSteps([{ ...step, command: turbo, environment }], root),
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
  assert.match(failed.errors()[0] ?? "", /2 of 3 planned task\(s\), 1 failed/u);
});

void test("fails a run whose tasks turbo cannot plan", (context) => {
  const unplanned = packagesRun(context, "unplanned");
  assert.equal(unplanned.run(), 1);
  assert.match(unplanned.errors()[0] ?? "", /could not list the tasks/u);
});
