import assert from "node:assert/strict";
import test from "node:test";

import { treeNodes } from "../../command-tree/index.js";

/** Verbs that would write to a pull request. Maia reads GitHub; its one pull request write is a merge a person alone confirms (pinned in the protocol merge tests), and a rerun reruns checks alone. */
const WRITE_VERBS = new Set([
  "close",
  "comment",
  "merge",
  "open",
  "push",
  "review",
]);

void test("offers one write to a pull request, a merge, and no command that opens, pushes, reviews or comments on one", () => {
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
    ["pr merge"],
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
      "pr.merge.confirm",
      "pr.merge.preview",
      "pr.status",
      "pr.unlink",
      "pr.watch",
    ],
  );
});
