import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import { isGreenCiRun, planRelease } from "./release-plan.mjs";

const sha = "61321b2d34b7eefcba4045cb4263bce01258f21f";
const repository = "vllnt/maia";
const greenPush = {
  conclusion: "success",
  event: "push",
  ["head_branch"]: "main",
  ["head_repository"]: { ["full_name"]: repository },
  ["head_sha"]: sha,
};

const tree = "e".repeat(40);
const canary = { artifacts: [], repository, sha, tree };
const testedHead = { ...canary, artifacts: [`tested-tree-${tree}`] };
const greenPullRequest = {
  ...greenPush,
  event: "pull_request",
  ["head_branch"]: "feat/x",
};

void test("a canary needs a green push, or a green pull request run of its tree", () => {
  assert.equal(isGreenCiRun(greenPush, canary), true);
  assert.equal(isGreenCiRun(greenPullRequest, testedHead), true);
});

void test("refuses a run that did not test the commit's own tree", () => {
  [
    greenPullRequest,
    { ...greenPush, conclusion: "failure" },
    { ...greenPush, ["head_sha"]: "f".repeat(40) },
    { ...greenPush, ["head_repository"]: { ["full_name"]: "fork/maia" } },
    { ...greenPush, event: "workflow_dispatch" },
    undefined,
  ].forEach((run) => {
    assert.equal(isGreenCiRun(run, canary), false);
  });
  assert.equal(
    isGreenCiRun(greenPullRequest, {
      ...canary,
      artifacts: [`tested-tree-${"d".repeat(40)}`],
    }),
    false,
  );
});

/**
 * A fixture repository whose `commit` adds one commit and returns its SHA.
 * @param {import("node:test").TestContext} context
 */
const fixtureRepository = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-release-plan-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  writeFileSync(join(root, "version.txt"), "0.0.0\n");
  /** @param {string} subject */
  const commit = (subject) => {
    writeFileSync(join(root, "notes.txt"), `${subject}\n`);
    runIsolatedGit({ arguments: ["add", "."], cwd: root });
    runIsolatedGit({
      arguments: ["commit", "--quiet", "-m", subject],
      cwd: root,
    });
    return runIsolatedGit({
      arguments: ["rev-parse", "HEAD"],
      cwd: root,
    }).trim();
  };
  /** @param {string} tag */
  const tag = (tag) => runIsolatedGit({ arguments: ["tag", tag], cwd: root });
  return { commit, root, tag };
};

void test("plans the next canary after every tagged or published one", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  commit("feat: first slice");
  tag("v0.1.0-canary.1");
  assert.deepEqual(planRelease({ published: ["0.1.0-canary.4"], root }), {
    channel: "canary",
    publish: true,
    reason: "Publishing 0.1.0-canary.5.",
    version: "0.1.0-canary.5",
  });
});
