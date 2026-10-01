import assert from "node:assert/strict";
import test from "node:test";

import {
  parseRefUpdates,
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

void test("keeps Git's repository locators away from the fast gate", () => {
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
