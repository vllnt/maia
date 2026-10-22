import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  gateNeeded,
  parseRefUpdates,
  pushedSince,
  pushesCommits,
  unlocatedEnvironment,
} from "./pre-push.mjs";

const zero = "0".repeat(40);
const commit = "a".repeat(40);

void test("parses the ref updates Git passes on standard input", () => {
  assert.deepEqual(
    parseRefUpdates(
      `refs/heads/main ${commit} refs/heads/main ${zero}\n\nincomplete line\n`,
    ),
    [
      {
        localRef: "refs/heads/main",
        localSha: commit,
        remoteRef: "refs/heads/main",
        remoteSha: zero,
      },
    ],
  );
});

void test("checks a push that updates a branch, not deletions or tags", () => {
  const branch = {
    localRef: "HEAD",
    localSha: commit,
    remoteRef: "refs/heads/x",
  };
  const deletion = {
    localRef: "(delete)",
    localSha: zero,
    remoteRef: "refs/heads/x",
  };
  const tag = {
    localRef: "refs/tags/v1",
    localSha: commit,
    remoteRef: "refs/tags/v1",
  };
  assert.equal(pushesCommits([branch]), true);
  assert.equal(pushesCommits([deletion, branch]), true);
  assert.equal(pushesCommits([deletion, tag]), false);
  assert.equal(pushesCommits([]), false);
});

void test("runs the gate when Git's input cannot be read", () => {
  assert.equal(gateNeeded(new Error("EAGAIN")), true);
  assert.equal(gateNeeded(""), false);
  assert.equal(gateNeeded(`(delete) ${zero} refs/heads/x ${commit}\n`), false);
  assert.equal(gateNeeded(`HEAD ${commit} refs/heads/x ${zero}\n`), true);
});

void test("keeps Git's repository locators away from the gate", () => {
  assert.deepEqual(
    unlocatedEnvironment({
      ["GIT_DIR"]: "/repo/.git",
      ["GIT_INDEX_FILE"]: "/repo/.git/index",
      ["GIT_WORK_TREE"]: "/repo",
      ["HOME"]: "/home/user",
      ["PATH"]: "/usr/bin",
    }),
    { ["HOME"]: "/home/user", ["PATH"]: "/usr/bin" },
  );
});

/**
 * A fixture repository with commits `first` and `second` on its branch, and
 * `other` on a branch from the initial commit.
 * @param {import("node:test").TestContext} context
 */
const pushRepository = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-pre-push-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root }).trim();
  const commitFile = (/** @type {string} */ name) => {
    writeFileSync(join(root, name), `${name}\n`);
    git(["add", name]);
    git(["commit", "--quiet", "--message", name]);
    return git(["rev-parse", "HEAD"]);
  };
  const initial = commitFile("initial");
  git(["switch", "--quiet", "--create", "other"]);
  const other = commitFile("other");
  git(["switch", "--quiet", "-"]);
  const first = commitFile("first");
  return { first, initial, other, root, second: commitFile("second") };
};

/** One pushed branch, as Git describes it. @param {string} local @param {string} remote */
const update = (local, remote) => `HEAD ${local} refs/heads/x ${remote}\n`;

void test("narrows the gate to a push that fast-forwards one branch from HEAD", (context) => {
  const { first, initial, other, root, second } = pushRepository(context);
  const since = (/** @type {string} */ input) =>
    pushedSince(parseRefUpdates(input), root);
  assert.equal(since(update(second, first)), first);
  assert.equal(since(update(second, zero)), undefined, "a new branch");
  assert.equal(since(update(second, other)), undefined, "a force push");
  assert.equal(since(update(first, initial)), undefined, "not HEAD");
  assert.equal(since(update(second, commit)), undefined, "an unknown commit");
  assert.equal(
    since(update(second, first) + `HEAD ${second} refs/heads/y ${first}\n`),
    undefined,
    "two branches",
  );
});
