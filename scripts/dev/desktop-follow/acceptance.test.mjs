import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runIsolatedGit } from "../../lib/process.mjs";

import { loadState } from "./effects.mjs";

const ACCEPTANCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "acceptance.mjs",
);
const REPORT = "desktop-follow-acceptance.json";

/** @param {import("node:test").TestContext} t */
const sandboxFor = (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-accept-")));
  t.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  return root;
};

/** @param {ReadonlyArray<string>} argv */
const acceptance = (argv) =>
  spawnSync(process.execPath, [ACCEPTANCE, ...argv], {
    encoding: "utf8",
    timeout: 120_000,
  });

/** @typedef {{ passed: boolean; steps: Array<{ detail: string; name: string; status: string }> }} Report */

/** @param {string} root @returns {Report} */
const reportOf = (root) => {
  /** @type {unknown} */
  const report = JSON.parse(readFileSync(join(root, REPORT), "utf8"));
  return /** @type {Report} */ (report);
};

void test("--fake passes every step: build, visible edit, rollback, stop", (t) => {
  const root = join(sandboxFor(t), "run");
  const result = acceptance(["--fake", "--root", root]);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = reportOf(root);
  assert.equal(report.passed, true);
  assert.deepEqual(
    report.steps.map(({ name, status }) => [name, status]),
    [
      ["baseline", "PASS"],
      ["visible edit", "PASS"],
      ["broken edit with rollback", "PASS"],
      ["stop", "PASS"],
    ],
  );
  const repo = join(root, "repo");
  const commitAt = (/** @type {string} */ revision) =>
    runIsolatedGit({ arguments: ["rev-parse", revision], cwd: repo }).trim();
  const state = loadState(join(root, "state/state.json"));
  assert.deepEqual(
    Object.values(state.bad).map(({ commit }) => commit),
    [commitAt("main")],
    "the broken edit is the one bad build",
  );
  assert.equal(
    state.current?.commit,
    commitAt("main~1"),
    "the visible edit runs again after the rollback",
  );
});

void test("reports FAIL, skips the rest and exits 1 when a step does not finish", (t) => {
  const root = join(sandboxFor(t), "run");
  const result = acceptance([
    "--fake",
    "--root",
    root,
    "--step-timeout",
    "0.05",
  ]);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  const report = reportOf(root);
  assert.equal(report.passed, false);
  assert.deepEqual(
    report.steps.map(({ status }) => status),
    ["FAIL", "SKIP", "SKIP", "SKIP"],
  );
  assert.match(report.steps[0]?.detail ?? "", /timed out waiting for/u);
});

void test("refuses a missing root, a used root and unknown options with exit 2", (t) => {
  const used = sandboxFor(t);
  writeFileSync(join(used, "file"), "x");
  const empty = join(used, "empty");
  mkdirSync(empty);
  const refused = [
    [[], /--root needs a directory/u],
    [["--root"], /argument missing/u],
    [["--root", used], /is not empty/u],
    [["--root", empty, "--bogus"], /Unknown option '--bogus'/u],
    [["--root", empty, "--step-timeout", "0"], /positive number of seconds/u],
  ];
  refused.forEach(([argv, message]) => {
    const result = acceptance(/** @type {string[]} */ (argv));
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /** @type {RegExp} */ (message));
    assert.match(result.stderr, /Usage: node/u);
  });
});
