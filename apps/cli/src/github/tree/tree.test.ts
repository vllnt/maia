import assert from "node:assert/strict";
import test from "node:test";

import { treeNodes } from "../../command-tree/index.js";

/** Verbs that would write to a pull request, which Maia reads and never changes; a rerun reruns its checks alone. */
const WRITE_VERBS = new Set(["close", "comment", "merge", "open", "push"]);

void test("offers no command that opens, pushes, merges or comments on a pull request", () => {
  const nodes = treeNodes();
  const pullRequest = nodes.filter(
    ({ operations, path }) =>
      path[0] === "pr" ||
      path.includes("github") ||
      operations.some((operation) => operation.startsWith("pr.")),
  );
  assert.deepEqual(
    pullRequest
      .filter(({ path }) => WRITE_VERBS.has(path.at(-1) ?? ""))
      .map(({ path }) => path.join(" ")),
    [],
  );
  assert.deepEqual(
    nodes
      .flatMap(({ operations }) => operations)
      .filter((operation) => operation.startsWith("pr."))
      .toSorted(),
    [
      "pr.checks.log.read",
      "pr.checks.rerun.confirm",
      "pr.checks.rerun.preview",
      "pr.link",
      "pr.status",
      "pr.unlink",
      "pr.watch",
    ],
  );
});
