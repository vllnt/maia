import assert from "node:assert/strict";
import test from "node:test";

import { comparedBranch } from "./branch.mjs";

const head = "d".repeat(40);

void test("a merge group compares with the base branch named in its queue branch", () => {
  const group = { ["GITHUB_EVENT_NAME"]: "merge_group" };
  assert.equal(
    comparedBranch({
      ...group,
      ["GITHUB_REF_NAME"]: `gh-readonly-queue/main/pr-1013-${head}`,
    }),
    "main",
  );
  assert.equal(
    comparedBranch({
      ...group,
      ["GITHUB_REF_NAME"]: `gh-readonly-queue/release/1.0/pr-7-${head}`,
    }),
    "release/1.0",
  );
});

void test("a pull request compares with its base branch and a push with its own", () => {
  assert.equal(
    comparedBranch({
      ["GITHUB_BASE_REF"]: "main",
      ["GITHUB_EVENT_NAME"]: "pull_request",
      ["GITHUB_REF_NAME"]: "7/merge",
    }),
    "main",
  );
  assert.equal(
    comparedBranch({
      ["GITHUB_BASE_REF"]: "",
      ["GITHUB_EVENT_NAME"]: "push",
      ["GITHUB_REF_NAME"]: "main",
    }),
    "main",
  );
  assert.equal(comparedBranch({}), "");
});

void test("a malformed queue branch names no base branch", () => {
  const malformed = [
    "gh-readonly-queue/main/pr-7-abc",
    "gh-readonly-queue/main",
    `gh-readonly-queue//pr-7-${head}`,
    `gh-readonly-queue/main/pr--${head}`,
  ];
  assert.deepEqual(
    malformed.map((reference) =>
      comparedBranch({
        ["GITHUB_EVENT_NAME"]: "merge_group",
        ["GITHUB_REF_NAME"]: reference,
      }),
    ),
    malformed,
  );
  // A push reads no base branch from its branch name.
  const pushed = `gh-readonly-queue/main/pr-7-${head}`;
  assert.equal(
    comparedBranch({
      ["GITHUB_EVENT_NAME"]: "push",
      ["GITHUB_REF_NAME"]: pushed,
    }),
    pushed,
  );
});
