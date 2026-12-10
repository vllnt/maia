import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

import {
  checkArchitecture,
  guardrails,
  listGuardrails,
} from "./architecture-manifest.mjs";

/** @param {Partial<import("./architecture-manifest.mjs").Guardrail>} fields */
const guardrail = (fields) => ({
  command: ["scripts/quality/a.mjs"],
  id: "a",
  local: true,
  owner: "tooling maintainers",
  removal: "never",
  rule: "a rule",
  runs: "CI",
  source: "scripts/quality/a.mjs",
  ...fields,
});

const shared = [
  guardrail({ id: "first" }),
  guardrail({ id: "second", source: "scripts/quality/b.mjs" }),
  guardrail({
    command: ["scripts/quality/c.mjs", "--base", "{base}"],
    id: "third",
    source: "scripts/quality/c.mjs",
  }),
];

void test("passes when every source exists and every command exits 0, running a shared command once", () => {
  /** @type {Array<string>} */
  const ran = [];
  const result = checkArchitecture({
    base: "origin/main",
    exists: () => true,
    list: shared,
    run: (arguments_) => {
      ran.push(arguments_.join(" "));
      return 0;
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(ran, [
    "scripts/quality/a.mjs",
    "scripts/quality/c.mjs --base origin/main",
  ]);
  assert.deepEqual(result.lines, ["pass first", "pass second", "pass third"]);
});

void test("fails every guardrail of a command that exits non-zero", () => {
  const result = checkArchitecture({
    base: "origin/main",
    exists: () => true,
    list: shared,
    run: (arguments_) => (arguments_[0] === "scripts/quality/a.mjs" ? 1 : 0),
  });
  assert.equal(result.ok, false);
  assert.match(result.lines[0] ?? "", /^FAIL first: .* exited 1/u);
  assert.match(result.lines[1] ?? "", /^FAIL second: /u);
  assert.equal(result.lines[2], "pass third");
});

void test("fails a guardrail whose source or script is missing, without running it", () => {
  /** @type {Array<string>} */
  const ran = [];
  const result = checkArchitecture({
    base: "origin/main",
    exists: (path) => path !== "scripts/quality/b.mjs",
    list: shared,
    run: (arguments_) => {
      ran.push(arguments_.join(" "));
      return 0;
    },
  });
  assert.equal(result.ok, false);
  assert.match(
    result.lines[1] ?? "",
    /^FAIL second: scripts\/quality\/b\.mjs is missing; .*architecture-manifest\.mjs/u,
  );
  assert.equal(ran.length, 2);
});

void test("skips a guardrail that needs private input but still requires its source", () => {
  const remote = guardrail({ id: "remote", local: false, runs: "CI only" });
  const run = () => assert.fail("a non-local guardrail never runs");
  assert.deepEqual(
    checkArchitecture({ base: "b", exists: () => true, list: [remote], run }),
    { lines: ["SKIP remote: runs in CI only"], ok: true },
  );
  assert.equal(
    checkArchitecture({ base: "b", exists: () => false, list: [remote], run })
      .ok,
    false,
  );
});

void test("the manifest names real checks, each with a rule, an owner and a removal condition", () => {
  const ids = guardrails.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
  guardrails.forEach((entry) => {
    [entry.source, entry.command[0] ?? ""].forEach((path) => {
      assert.ok(existsSync(join(repositoryRoot, path)), `${entry.id}: ${path}`);
    });
    [entry.rule, entry.owner, entry.removal, entry.runs].forEach((text) => {
      assert.ok(text.trim() !== "", `${entry.id} names every field`);
    });
  });
  const listed = listGuardrails(guardrails);
  ids.forEach((id) => {
    assert.match(listed, new RegExp(`^${id}: `, "mu"));
  });
});

void test("real checks in a scratch folder: an exiting-1 script and a deleted script both fail", () => {
  const root = mkdtempSync(join(tmpdir(), "architecture-manifest-"));
  try {
    writeFileSync(join(root, "pass.mjs"), "");
    writeFileSync(join(root, "fail.mjs"), "process.exitCode = 1;");
    const list = [
      guardrail({ command: ["pass.mjs"], id: "pass", source: "pass.mjs" }),
      guardrail({ command: ["fail.mjs"], id: "fail", source: "fail.mjs" }),
      guardrail({ command: ["gone.mjs"], id: "gone", source: "gone.mjs" }),
    ];
    const result = checkArchitecture({
      base: "origin/main",
      exists: (path) => existsSync(join(root, path)),
      list,
      run: (arguments_) =>
        runCommand({
          arguments: arguments_,
          command: process.execPath,
          cwd: root,
        }).status,
    });
    assert.equal(result.ok, false);
    assert.equal(result.lines[0], "pass pass");
    assert.match(result.lines[1] ?? "", /^FAIL fail: node fail\.mjs exited 1/u);
    assert.match(result.lines[2] ?? "", /^FAIL gone: gone\.mjs is missing/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("pnpm check:architecture --list prints the manifest and runs nothing", () => {
  const result = runCommand({
    arguments: ["scripts/quality/architecture-manifest.mjs", "--list"],
    command: process.execPath,
    cwd: repositoryRoot,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), listGuardrails(guardrails));
});
