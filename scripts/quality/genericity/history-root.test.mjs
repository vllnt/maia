import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  checkHistoryRoot,
  historyRootFile,
  historyRootFix,
} from "./history-root.mjs";

/**
 * A fixture repository whose `main` grows from `publicRoot`, and an `old`
 * branch with a root of its own.
 * @param {import("node:test").TestContext} context
 */
const rootedRepository = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-history-root-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root }).trim();
  const commit = (/** @type {string} */ message) => {
    git(["commit", "--quiet", "--allow-empty", "--message", message]);
    return git(["rev-parse", "HEAD"]);
  };
  git(["switch", "--quiet", "--create", "main"]);
  const publicRoot = commit("public root");
  mkdirSync(join(root, ".github"));
  writeFileSync(join(root, historyRootFile), `${publicRoot}\n`);
  git(["add", historyRootFile]);
  commit("name the root");
  git(["switch", "--quiet", "--orphan", "old"]);
  commit("old root");
  git(["switch", "--quiet", "main"]);
  return { git, root };
};

void test("names this repository's one root commit", () => {
  const named = readFileSync(join(repositoryRoot, historyRootFile), "utf8");
  assert.match(named, /^[0-9a-f]{40}\n$/u);
});

void test("passes a history rooted at the named root and refuses another root", (context) => {
  const { git, root } = rootedRepository(context);
  assert.equal(checkHistoryRoot(root, "main").status, 0);
  const old = checkHistoryRoot(root, "old");
  assert.equal(old.status, 1);
  assert.match(old.lines[0] ?? "", /^1 root commit\(s\) other than /u);
  assert.equal(old.lines.at(-1), historyRootFix);
  git(["merge", "--quiet", "--allow-unrelated-histories", "--no-edit", "old"]);
  assert.equal(checkHistoryRoot(root, "HEAD").status, 1, "a merge carries it");
});

void test("cannot tell from a shallow clone or without the named root", (context) => {
  const { git, root } = rootedRepository(context);
  const shallow = join(root, "shallow");
  runIsolatedGit({
    arguments: ["clone", "--quiet", "--depth=1", `file://${root}`, shallow],
    cwd: root,
  });
  assert.equal(checkHistoryRoot(shallow, "HEAD").status, 2);
  writeFileSync(join(root, historyRootFile), "deadbeef\n");
  assert.deepEqual(checkHistoryRoot(root, "HEAD"), {
    lines: [`unverified: ${historyRootFile} is missing or holds no commit SHA`],
    status: 2,
  });
  git(["rm", "--quiet", "--force", historyRootFile]);
  assert.equal(checkHistoryRoot(root, "HEAD").status, 2);
});
