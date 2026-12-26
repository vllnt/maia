import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import { runCommand } from "../../lib/process.mjs";

import {
  checkArchitecture,
  checks,
  listChecks,
  manifestFindings,
  reportLines,
} from "./architecture-manifest.mjs";

/** @param {string} id @param {string} source */
const rule = (id, source) => ({
  id,
  owner: "tooling maintainers",
  removal: "never",
  rule: `${id} holds`,
  source,
});

/**
 * @param {string} id
 * @param {Partial<import("./architecture-manifest.mjs").Check>} [fields]
 * @returns {import("./architecture-manifest.mjs").Check}
 */
const check = (id, fields = {}) => ({
  ci: "static checks job",
  command: [`${id}.mjs`],
  id,
  local: true,
  rules: [rule(id, `${id}.mjs`)],
  runs: "CI",
  script: `${id}.mjs`,
  ...fields,
});

/** @param {ReadonlyArray<{ check: { id: string }; outcome: string }>} results */
const outcomes = (results) =>
  Object.fromEntries(
    results.map(({ check: { id }, outcome }) => [id, outcome]),
  );

void test("a check that guards several rules runs once, and the base reaches its command", () => {
  /** @type {Array<string>} */
  const ran = [];
  const list = [
    check("policy", {
      rules: [rule("first", "policy.mjs"), rule("second", "second.mjs")],
    }),
    check("growth", { command: ["growth.mjs", "--base", "{base}"] }),
  ];
  const { ok, results } = checkArchitecture({
    base: "origin/main",
    exists: () => true,
    list,
    run: (arguments_) => {
      ran.push(arguments_.join(" "));
      return 0;
    },
  });
  assert.equal(ok, true);
  assert.deepEqual(ran, ["policy.mjs", "growth.mjs --base origin/main"]);
  assert.deepEqual(outcomes(results), { growth: "passed", policy: "passed" });
});

const mixed = [
  check("fails"),
  check("gone", { rules: [rule("gone", "gone-source.mjs")] }),
  check("private", { local: false, runs: "CI only" }),
  check("passes"),
];

/** Runs `mixed`: fails.mjs exits 1 and gone-source.mjs is missing. */
const runMixed = () =>
  checkArchitecture({
    base: "b",
    exists: (path) => path !== "gone-source.mjs",
    list: mixed,
    run: (arguments_) => (arguments_[0] === "fails.mjs" ? 1 : 0),
  });

void test("a failed command or a missing file fails the run", () => {
  const { ok, results } = runMixed();
  assert.equal(ok, false);
  assert.deepEqual(outcomes(results), {
    fails: "failed",
    gone: "missing",
    passes: "passed",
    private: "skipped",
  });
});

void test("the report names each failure and says a skipped check is not a pass", () => {
  const lines = reportLines(runMixed().results);
  assert.match(lines.join("\n"), /^FAIL fails: node fails\.mjs exited 1/mu);
  assert.match(lines.join("\n"), /^FAIL gone: gone-source\.mjs is missing/mu);
  assert.equal(
    lines.at(-2),
    "check:architecture: 1 of 3 local checks passed; failed: fails, gone.",
  );
  assert.equal(
    lines.at(-1),
    "Not run, and not passes: private. Exit 0 covers the local checks only.",
  );
});

void test("skipped checks keep exit 0 when every local check passes, but still need their files", () => {
  const list = [check("private", { local: false })];
  const run = () => assert.fail("a skipped check never runs");
  assert.equal(
    checkArchitecture({ base: "b", exists: () => true, list, run }).ok,
    true,
  );
  assert.equal(
    checkArchitecture({ base: "b", exists: () => false, list, run }).ok,
    false,
  );
});

void test("real checks in a scratch folder: an exiting-1 script and a deleted script both fail", () => {
  const root = mkdtempSync(join(tmpdir(), "architecture-manifest-"));
  try {
    writeFileSync(join(root, "pass.mjs"), "");
    writeFileSync(join(root, "fail.mjs"), "process.exitCode = 1;");
    const { ok, results } = checkArchitecture({
      base: "origin/main",
      exists: (path) => existsSync(join(root, path)),
      list: [check("pass"), check("fail"), check("gone")],
      run: (arguments_) =>
        runCommand({
          arguments: arguments_,
          command: process.execPath,
          cwd: root,
        }).status,
    });
    assert.equal(ok, false);
    assert.deepEqual(outcomes(results), {
      fail: "failed",
      gone: "missing",
      pass: "passed",
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("the manifest names real files, and every rule has an owner and a removal condition", () => {
  assert.deepEqual(manifestFindings(checks), []);
  checks.forEach((entry) => {
    [entry.script, ...entry.rules.map(({ source }) => source)].forEach(
      (path) => {
        assert.ok(
          existsSync(join(repositoryRoot, path)),
          `${entry.id}: ${path}`,
        );
      },
    );
  });
});

void test("an entry without an owner or a removal condition fails the run and names the fix", () => {
  const fix = "fill it in scripts/quality/arch/architecture-manifest.mjs";
  const list = [
    check("owned", { rules: [{ ...rule("owned", "owned.mjs"), owner: " " }] }),
    check("kept", { rules: [{ ...rule("kept", "kept.mjs"), removal: "" }] }),
    check("empty", { ci: "", command: [], rules: [], runs: "" }),
    check(" owned "),
  ];
  const findings = manifestFindings(list);
  assert.deepEqual(findings, [
    `owned/owned: names no owner; ${fix}`,
    `kept/kept: names no removal; ${fix}`,
    `empty: names no ci; ${fix}`,
    `empty: names no runs; ${fix}`,
    `empty: guards no rule; ${fix}`,
    `empty: has an empty command; ${fix}`,
    "owned: the id is used twice; rename one",
    "owned/owned: the id is used twice; rename one",
  ]);
});

void test("an incomplete entry fails a run whose commands all pass, and the report names it", () => {
  const fix = "fill it in scripts/quality/arch/architecture-manifest.mjs";
  const list = [
    check("owned", { rules: [{ ...rule("owned", "owned.mjs"), owner: " " }] }),
    check("empty", { command: [] }),
  ];
  const result = checkArchitecture({
    base: "b",
    exists: () => true,
    list,
    run: () => 0,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.findings, manifestFindings(list));
  const lines = reportLines(result.results, result.findings);
  assert.equal(lines[0], `FAIL manifest: owned/owned: names no owner; ${fix}`);
  assert.match(lines.at(-2) ?? "", /the manifest has 2 incomplete entries\.$/u);
});

void test("pnpm check:architecture --list prints the manifest and runs nothing", () => {
  const result = runCommand({
    arguments: ["scripts/quality/arch/architecture-manifest.mjs", "--list"],
    command: process.execPath,
    cwd: repositoryRoot,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), listChecks(checks));
  assert.match(
    result.stdout,
    /^public-check: .*skipped by check:architecture/mu,
  );
});

void test("a skipped check with its own reason says it was not run, and why", () => {
  const list = [
    check("native", { local: false, skip: "no baselined package yet" }),
  ];
  const { results } = checkArchitecture({
    base: "b",
    exists: () => true,
    list,
    run: () => assert.fail("a skipped check never runs"),
  });
  assert.equal(
    reportLines(results)[0],
    "SKIP native: not run: no baselined package yet",
  );
  assert.match(
    listChecks(list),
    /skipped by check:architecture: no baselined package yet/u,
  );
});

void test("the differential suite is listed, and skipped until a native build exists", () => {
  const entry = checks.find(({ id }) => id === "test-diff");
  assert.equal(entry?.local, false);
  assert.equal(entry.skip, "native target not built yet; see P0-5/P0-6");
  assert.deepEqual(entry.command, [
    "scripts/quality/test-diff.mjs",
    "--target",
    "native",
  ]);
});
