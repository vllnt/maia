import assert from "node:assert/strict";
import test from "node:test";

import { inspectTestGit, testGitMessage } from "./test-git-policy.mjs";

/** @param {string} content @param {string} [path] */
const inspect = (content, path = "scripts/x/x.test.mjs") =>
  inspectTestGit({ content, path });

void test("rejects tests that spawn Git outside the isolated helpers", () => {
  const spawned = [
    'spawnSync("git", ["init"]);',
    'execFileSync("git", ["rev-parse", "HEAD"], { cwd });',
    "child_process.execSync(`git status`);",
    'exec("git status");',
    'await execFilePromise("git", ["rev-parse"]);',
    'Command.make("git", "init");',
    'runCommand({ arguments: ["init"], command: "git", cwd });',
    'runCommand({ command: "git", cwd, isolatedGit: false });',
  ];
  spawned.forEach((content) => {
    assert.deepEqual(
      inspect(content),
      [`scripts/x/x.test.mjs: ${testGitMessage}`],
      content,
    );
  });
  assert.equal(
    inspect('spawnSync("git", ["init"]);', "apps/x/src/a.test.ts").length,
    1,
  );
});

void test("accepts the isolated helpers, other commands and non-test files", () => {
  const accepted = [
    'runIsolatedGit({ arguments: ["init"], cwd });',
    "initializeFixtureRepository(root);",
    'runCommand({ command: "git", cwd, isolatedGit: true });',
    'spawnSync("node", ["--version"]);',
    'const fixture = { vcs: "git" };',
    'const name = "git";',
  ];
  accepted.forEach((content) => {
    assert.deepEqual(inspect(content), [], content);
  });
  assert.deepEqual(
    inspect('spawnSync("git", ["init"]);', "scripts/x/run.mjs"),
    [],
  );
  assert.deepEqual(
    inspect('spawnSync("git", ["init"]);', "scripts/lib/process.test.mjs"),
    [],
    "the helper's own tests contrast unisolated Git",
  );
});
