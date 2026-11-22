import assert from "node:assert/strict";
import test from "node:test";

import { treeNodes } from "../../command-tree/index.js";
import { CONNECTION_TREE } from "../../connection/tree/index.js";

import { PR_TREE } from "./tree.js";

const GITHUB_LEAVES = [
  ...PR_TREE.leaves,
  ...CONNECTION_TREE.leaves.filter(([usage]) =>
    usage.startsWith("connection github "),
  ),
];

/** Verbs that would write to a pull request, which Maia reads and never changes. */
const WRITE_VERBS = new Set(["close", "comment", "merge", "open", "push"]);

void test("names an exported runner for every GitHub leaf", async () => {
  const missing = await Promise.all(
    GITHUB_LEAVES.map(async (row) => {
      const [load, name] = row[4].run;
      return typeof Reflect.get(await load(), name) === "function"
        ? []
        : [row[0]];
    }),
  );
  assert.equal(GITHUB_LEAVES.length, 6);
  assert.deepEqual(missing.flat(), []);
});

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
    ["pr.link", "pr.status", "pr.watch"],
  );
});
