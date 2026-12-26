import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import { policyPath } from "./policy-carry.mjs";
import { commit, inRepository, original, part } from "./testing/fixture.mjs";
import { adapter, policyText, split } from "./testing/policy-fixture.mjs";

/**
 * The baseline check run as CI runs it, on a repository whose base branch
 * lists the original and whose split moves the path to its part, with
 * `text` as the policy in the tree.
 * @param {string} text
 */
const runAfterSplit = (text) => {
  /** @type {import("node:child_process").SpawnSyncReturns<string> | undefined} */
  let result;
  inRepository(
    (root, write) => {
      Object.entries(split).forEach(([path, text]) => {
        write(path, text);
      });
      write(policyPath, text);
      commit(root);
      result = spawnSync(
        process.execPath,
        [join(repositoryRoot, "scripts/quality/shrink/shrink-only.mjs"), root],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            ["GITHUB_ACTIONS"]: "true",
            ["KNOWN_FAILURES_BASE"]: "base",
          },
        },
      );
    },
    { [policyPath]: policyText([adapter([original])]) },
  );
  return result;
};

void test("run on a repository, the check passes a split of the allow-list", () => {
  const result = runAfterSplit(policyText([adapter([part])]));
  assert.equal(result?.status, 0);
  assert.match(result?.stdout ?? "", /allow-list, none grew since base/u);
});

void test("run on a repository, the check fails a widened allow-list", () => {
  const result = runAfterSplit(policyText([adapter([part, "pkg/src/*.ts"])]));
  assert.equal(result?.status, 1);
  assert.match(
    result?.stderr ?? "",
    /adapter "Event journal" lists pkg\/src\/\*\.ts, an entry the base lacks/u,
  );
});

void test("run on a repository, a data: early exit cannot pass a widened policy", () => {
  const exits = 'if (import.meta.url.startsWith("data:")) process.exit(0);\n';
  const result = runAfterSplit(
    policyText([adapter([part])]).replace("?? false", "?? true") + exits,
  );
  assert.equal(result?.status, 1);
  assert.match(
    result?.stderr ?? "",
    /the change edits the code around the list of adapters/u,
  );
});
