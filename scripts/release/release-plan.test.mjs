import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  isGreenCiRun,
  latestNightlyTag,
  nightlySkipReason,
  planRelease,
  reachesReleasePackage,
} from "./release-plan.mjs";

const sha = "61321b2d34b7eefcba4045cb4263bce01258f21f";
const repository = "vllnt/maia";
const greenPush = {
  conclusion: "success",
  event: "push",
  ["head_branch"]: "main",
  ["head_repository"]: { ["full_name"]: repository },
  ["head_sha"]: sha,
};

void test("a nightly needs a green push to main; a canary any green run here", () => {
  const nightly = {
    channel: /** @type {const} */ ("nightly"),
    repository,
    sha,
  };
  const canary = { ...nightly, channel: /** @type {const} */ ("canary") };
  const greenPullRequest = {
    ...greenPush,
    event: "pull_request",
    ["head_branch"]: "feat/x",
  };
  assert.equal(isGreenCiRun(greenPush, nightly), true);
  assert.equal(isGreenCiRun(greenPullRequest, nightly), false);
  assert.equal(isGreenCiRun(greenPullRequest, canary), true);
  [
    { ...greenPush, conclusion: "failure" },
    { ...greenPush, ["head_sha"]: "f".repeat(40) },
    {
      ...greenPullRequest,
      ["head_repository"]: { ["full_name"]: "fork/maia" },
    },
    { ...greenPush, event: "workflow_dispatch" },
    undefined,
  ].forEach((run) => {
    assert.equal(isGreenCiRun(run, canary), false);
  });
});

void test("finds the newest nightly tag by its numbers", () => {
  assert.equal(
    latestNightlyTag([
      "v0.1.0-nightly.20261022.9",
      "v0.1.0-nightly.20261022.10",
      "v0.1.0-nightly.20261021.30",
      "v0.1.0-canary.99",
      "v0.1.0",
      "",
    ]),
    "v0.1.0-nightly.20261022.10",
  );
  assert.equal(
    latestNightlyTag([
      "v0.1.0-nightly.20261022.2",
      "v0.2.0-nightly.20261001.1",
    ]),
    "v0.2.0-nightly.20261001.1",
  );
  assert.equal(latestNightlyTag(["v0.1.0-canary.3"]), undefined);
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

void test("publishes the next version unless the plan says to skip", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  commit("feat: first slice");
  tag("v0.1.0-nightly.20261022.1");
  const input = {
    channel: /** @type {const} */ ("nightly"),
    date: "20261022",
    published: ["0.1.0-nightly.20261022.4"],
    root,
    skip: undefined,
  };
  assert.deepEqual(planRelease(input), {
    channel: "nightly",
    publish: true,
    reason: "Publishing 0.1.0-nightly.20261022.5.",
    version: "0.1.0-nightly.20261022.5",
  });
  assert.equal(
    planRelease({ ...input, channel: "canary" }).version,
    "0.1.0-canary.1",
  );
  assert.deepEqual(planRelease({ ...input, skip: "Nothing new." }), {
    publish: false,
    reason: "Nothing new.",
  });
});

void test("skips a nightly of a commit the last nightly already contains", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  const older = commit("feat: older slice");
  const newer = commit("feat: newer slice");
  const last = "v0.1.0-nightly.20261022.1";
  tag(last);
  assert.equal(nightlySkipReason(root, undefined, newer), undefined);
  [older, newer].forEach((commitSha) => {
    assert.equal(
      nightlySkipReason(root, last, commitSha),
      `${last} already contains ${commitSha}.`,
    );
  });
});

void test("publishes a nightly for a change that reaches a public package", () => {
  [
    { path: "packages/protocol/src/index.ts", reaches: true },
    { path: "services/node/src/index.ts", reaches: true },
    { path: "apps/cli/README.md", reaches: true },
    { path: "pnpm-lock.yaml", reaches: true },
    { path: "apps/site/src/index.ts", reaches: false },
    { path: "apps/desktop/src/main.ts", reaches: false },
    { path: "docs/release.md", reaches: false },
  ].forEach(({ path, reaches }) => {
    assert.equal(reachesReleasePackage(repositoryRoot, [path]), reaches, path);
  });
  assert.equal(reachesReleasePackage(repositoryRoot, []), false);
});
