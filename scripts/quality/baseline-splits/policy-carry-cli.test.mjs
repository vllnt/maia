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
 * `files` as the policy's adapters.
 * @param {ReadonlyArray<string>} files
 */
const runAfterSplit = (files) => {
  /** @type {import("node:child_process").SpawnSyncReturns<string> | undefined} */
  let result;
  inRepository(
    (root, write) => {
      Object.entries(split).forEach(([path, text]) => {
        write(path, text);
      });
      write(policyPath, policyText([adapter(files)]));
      commit(root);
      result = spawnSync(
        process.execPath,
        [join(repositoryRoot, "scripts/quality/shrink-only.mjs"), root],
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
  const result = runAfterSplit([part]);
  assert.equal(result?.status, 0);
  assert.match(result?.stdout ?? "", /allow-list, none grew since base/u);
});

void test("run on a repository, the check fails a widened allow-list", () => {
  const result = runAfterSplit([part, "pkg/src/*.ts"]);
  assert.equal(result?.status, 1);
  assert.match(
    result?.stderr ?? "",
    /adapter "Event journal" lists pkg\/src\/\*\.ts, an entry the base lacks/u,
  );
});
