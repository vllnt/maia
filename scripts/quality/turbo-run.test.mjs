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
 * A stand-in for turbo 2.11 as measured: on SIGTERM it writes its run
 * summary and exits 0, and the summary counts cache hits apart from
 * `success`. `--dry=json` plans three tasks.
 */
const fakeTurbo = `#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
const mode = process.env.FAKE_TURBO_MODE ?? "";
if (process.argv.includes("--dry=json")) {
  if (mode === "unplanned") process.exit(1);
  process.stdout.write(JSON.stringify({ tasks: [{}, {}, {}] }));
  process.exit(0);
}
const executions = {
  between: { attempted: 2, cached: 0, failed: 0, success: 2 },
  complete: { attempted: 3, cached: 2, failed: 0, success: 1 },
  signal: { attempted: 3, cached: 0, failed: 0, success: 2 },
  unplanned: { attempted: 3, cached: 0, failed: 0, success: 3 },
};
const write = () => {
  mkdirSync(".turbo/runs", { recursive: true });
  writeFileSync(
    ".turbo/runs/" + String(process.pid) + ".json",
    JSON.stringify({ execution: { ...executions[mode], exitCode: 0 } }),
  );
};
if (mode === "signal" || mode === "between") {
  process.on("SIGTERM", () => {
    write();
    console.log("Shutting down Turborepo tasks...");
    process.exit(0);
  });
  process.kill(process.pid, "SIGTERM");
  setInterval(() => {}, 1000);
} else if (mode in executions) {
  write();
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
  assert.equal(complete.run(), 0);
  assert.deepEqual(readdirSync(join(complete.root, ".turbo", "runs")), []);
});

void test("fails a run with no fresh summary, or whose tasks turbo cannot plan", (context) => {
  const stale = packagesRun(context, "none");
  const runs = join(stale.root, ".turbo", "runs");
  mkdirSync(runs, { recursive: true });
  const old = join(runs, "old.json");
  writeFileSync(
    old,
    JSON.stringify({
      execution: { attempted: 3, cached: 0, failed: 0, success: 3 },
    }),
  );
  const hourAgo = new Date(Date.now() - 3_600_000);
  utimesSync(old, hourAgo, hourAgo);
  assert.equal(stale.run(), 1, "a stale summary");
  assert.match(stale.errors()[0] ?? "", /no readable run summary/u);
  assert.ok(existsSync(old), "a stale summary stays");
  const unplanned = packagesRun(context, "unplanned");
  assert.equal(unplanned.run(), 1);
  assert.match(unplanned.errors()[0] ?? "", /could not list the tasks/u);
});
