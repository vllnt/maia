import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  initializeFixtureRepository,
  runCommand,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  isGreenCiRun,
  mayPublish,
  onMainOf,
  planRelease,
  staleSource,
  tipOf,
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
  /** @param {ReadonlyArray<string>} arguments_ */
  const git = (arguments_) =>
    runIsolatedGit({ arguments: [...arguments_], cwd: root });
  return { commit, git, root, tag };
};

void test("plans the next canary after every tagged or published one", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  commit("feat: first slice");
  tag("v0.1.0-canary.1");
  const tip = commit("feat: second slice");
  assert.deepEqual(
    planRelease({
      published: ["0.1.0-canary.4"],
      root,
      source: { onMain: true, sha: tip, tip },
    }),
    {
      channel: "canary",
      publish: true,
      reason: "Publishing 0.1.0-canary.5.",
      release: true,
      version: "0.1.0-canary.5",
    },
  );
});

void test("only a real run of main may publish", () => {
  const main = "refs/heads/main";
  assert.equal(mayPublish({ dryRun: false, ref: main }), true);
  assert.equal(mayPublish({ dryRun: true, ref: main }), false);
  assert.equal(mayPublish({ dryRun: false, ref: "refs/heads/feat/x" }), false);
  assert.equal(mayPublish({ dryRun: true, ref: "refs/heads/feat/x" }), false);
  assert.equal(mayPublish({ dryRun: false, ref: "refs/tags/v0.1.0" }), false);
  assert.equal(mayPublish({ dryRun: false, ref: "" }), false);
});

void test("reads the tip of main from the GitHub reference", () => {
  assert.equal(tipOf({ object: { sha } }), sha);
  [{}, { object: {} }, { object: { sha: "" } }, undefined].forEach((value) => {
    assert.throws(() => tipOf(value), /did not name the tip of main/u);
  });
});

void test("publishes the tip of main when no canary carries it yet", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  const first = commit("feat: first slice");
  tag("v0.1.0-canary.1");
  const tip = commit("feat: second slice");
  assert.deepEqual(
    planRelease({
      published: [],
      root,
      source: { onMain: true, sha: tip, tip },
    }),
    {
      channel: "canary",
      publish: true,
      reason: "Publishing 0.1.0-canary.2.",
      release: true,
      version: "0.1.0-canary.2",
    },
  );
  assert.equal(staleSource({ onMain: true, root, sha: tip, tip }), "");
  assert.notEqual(first, tip);
});

void test("publishes a commit of main that main moved past while its CI ran", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  commit("feat: first slice");
  tag("v0.1.0-canary.1");
  const green = commit("feat: second slice");
  const tip = commit("feat: third slice, its CI still running");
  assert.deepEqual(
    planRelease({
      published: ["0.1.0-canary.1"],
      root,
      source: { onMain: true, sha: green, tip },
    }),
    {
      channel: "canary",
      publish: true,
      reason: "Publishing 0.1.0-canary.2.",
      release: true,
      version: "0.1.0-canary.2",
    },
  );
});

void test("refuses an older commit once a canary of a newer one carries it", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  const older = commit("feat: first slice, its CI finished last");
  const newer = commit("feat: second slice, published first");
  tag("v0.1.0-canary.2");
  const plan = planRelease({
    published: ["0.1.0-canary.2"],
    root,
    source: { onMain: true, sha: older, tip: newer },
  });
  assert.equal(plan.publish, false);
  assert.equal(plan.release, undefined);
  assert.match(plan.reason, /v0\.1\.0-canary\.2 already carries/u);
  assert.equal(plan.version, undefined);
});

void test("refuses a commit that main does not hold", (context) => {
  const { commit, git, root } = fixtureRepository(context);
  const tip = commit("feat: first slice");
  git(["switch", "--quiet", "--create", "feat/not-merged"]);
  const branch = commit("feat: only on the branch");
  const plan = planRelease({
    published: [],
    root,
    source: { onMain: false, sha: branch, tip },
  });
  assert.equal(plan.publish, false);
  assert.match(plan.reason, /does not hold/u);
});

void test("main holds a commit when the tip is it or ahead of it", () => {
  assert.equal(onMainOf({ status: "identical" }), true);
  assert.equal(onMainOf({ status: "ahead" }), true);
  assert.equal(onMainOf({ status: "behind" }), false);
  assert.equal(onMainOf({ status: "diverged" }), false);
  [{}, { status: "" }, undefined].forEach((value) => {
    assert.throws(() => onMainOf(value), /did not compare/u);
  });
});

void test("refuses the tip that the newest canary already carries", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  commit("feat: first slice");
  const tip = commit("feat: second slice");
  tag("v0.1.0-canary.2");
  const plan = planRelease({
    published: ["0.1.0-canary.2"],
    root,
    source: { onMain: true, sha: tip, tip },
  });
  assert.equal(plan.publish, false);
  assert.match(plan.reason, /v0\.1\.0-canary\.2 already carries/u);
});

void test("refuses a tip that a canary built from a branch already carries", (context) => {
  const { commit, git, root, tag } = fixtureRepository(context);
  const tip = commit("feat: first slice");
  git(["switch", "--quiet", "--create", "feat/older-dispatch"]);
  commit("feat: only on the branch");
  tag("v0.1.0-canary.3");
  git(["switch", "--quiet", "-"]);
  assert.match(
    staleSource({ onMain: true, root, sha: tip, tip }),
    /already carries/u,
  );
});

void test("takes the newest canary by its numbers, not by its spelling", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  commit("feat: first slice");
  tag("v0.1.0-canary.9");
  const second = commit("feat: second slice");
  tag("v0.1.0-canary.10");
  assert.match(
    staleSource({ onMain: true, root, sha: second, tip: second }),
    /v0\.1\.0-canary\.10 already carries/u,
  );
  const tip = commit("feat: third slice");
  assert.equal(staleSource({ onMain: true, root, sha: tip, tip }), "");
});

void test("ignores tags that look like a canary but are not one", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  const first = commit("feat: first slice");
  const tip = commit("feat: second slice");
  const malformed = [
    "v9.9.9-canary.preview",
    "v9.9.9-canary.1.2",
    "v9.9.9-canary.01",
    "v9.9-canary.3",
    "v9.9.9-canary.x1",
  ];
  malformed.forEach(tag);
  assert.equal(staleSource({ onMain: true, root, sha: tip, tip }), "");
  runIsolatedGit({
    arguments: ["tag", "v0.1.0-canary.4", first],
    cwd: root,
  });
  assert.equal(staleSource({ onMain: true, root, sha: tip, tip }), "");
  assert.match(
    staleSource({ onMain: true, root, sha: first, tip: first }),
    /v0\.1\.0-canary\.4 already carries/u,
  );
});

void test("a higher tag that publishedChannelOf refuses never hides the canary on the tip", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  const unrelated = commit("feat: first slice");
  const tip = commit("feat: second slice");
  runIsolatedGit({ arguments: ["tag", "v0.1.0-canary.4", tip], cwd: root });
  [
    "v9.9.9-canary.0",
    "v9.9.9-canary.9007199254740993",
    "v9.9.9-canary.99999999999999999999",
    "v9.9.9-canary.preview",
  ].forEach((name) => {
    runIsolatedGit({ arguments: ["tag", name, unrelated], cwd: root });
    assert.match(
      staleSource({ onMain: true, root, sha: tip, tip }),
      /v0\.1\.0-canary\.4 already carries/u,
      name,
    );
  });
  tag("v0.1.0-canary.5");
  assert.match(
    staleSource({ onMain: true, root, sha: tip, tip }),
    /v0\.1\.0-canary\.5 already carries/u,
  );
});

void test("a run that publishes nothing builds the commit it is given and may be older", (context) => {
  const { commit, root, tag } = fixtureRepository(context);
  commit("feat: first slice");
  tag("v0.1.0-canary.1");
  commit("feat: second slice");
  const plan = planRelease({ published: [], root });
  assert.equal(plan.publish, true);
  assert.equal(plan.release, false);
  assert.equal(plan.version, "0.1.0-canary.2");
  assert.match(plan.reason, /publishing nothing/u);
});

void test("the command refuses a run that does not say which reference it started from", () => {
  const result = runCommand({
    arguments: [
      fileURLToPath(new URL("release-plan.mjs", import.meta.url)),
      "--channel",
      "canary",
      "--sha",
      sha,
    ],
    command: process.execPath,
    cwd: tmpdir(),
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Expected --ref/u);
});
