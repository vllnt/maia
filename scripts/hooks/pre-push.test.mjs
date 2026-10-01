import assert from "node:assert/strict";
import test from "node:test";

import {
  gateNeeded,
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
