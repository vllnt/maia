import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runIsolatedGit } from "../lib/process.mjs";

import {
  applyBump,
  bumpFromCommits,
  channelOf,
  parseVersion,
  prereleaseVersion,
  resolveRelease,
  upcomingVersion,
} from "./version.mjs";

void test("parses release and pre-release versions and refuses invalid ones", () => {
  assert.deepEqual(parseVersion("0.4.0-nightly.20261001.2"), {
    major: 0,
    minor: 4,
    patch: 0,
    prerelease: ["nightly", "20261001", "2"],
  });
  assert.throws(() => parseVersion("1.2"));
  assert.throws(() => parseVersion("01.2.3"));
  assert.throws(() => parseVersion("1.2.3-rc.01"));
});

void test("derives the channel from the version suffix", () => {
  assert.equal(channelOf("0.4.0"), "stable");
  assert.equal(channelOf("0.4.0-rc.1"), "next");
  assert.equal(channelOf("0.4.0-nightly.20261001.1"), "nightly");
  assert.equal(channelOf("0.4.0-canary.7"), "canary");
  assert.throws(() => channelOf("0.4.0-beta.1"), /no release channel/u);
});

void test("reads the bump from Conventional Commits", () => {
  assert.equal(bumpFromCommits(["docs: typo", "chore: tidy"], 0), "none");
  assert.equal(bumpFromCommits(["fix(cli): flag", "docs: x"], 0), "patch");
  assert.equal(bumpFromCommits(["fix: a", "feat(node): b"], 0), "minor");
  // While the major is 0, a breaking change raises the minor.
  assert.equal(bumpFromCommits(["feat!: drop v1"], 0), "minor");
  assert.equal(bumpFromCommits(["feat!: drop v1"], 1), "major");
  assert.equal(
    bumpFromCommits(["fix: x\n\nBREAKING CHANGE: renamed a flag"], 2),
    "major",
  );
});

void test("applies a bump to the last stable version", () => {
  assert.equal(applyBump("1.2.3", "major"), "2.0.0");
  assert.equal(applyBump("1.2.3", "minor"), "1.3.0");
  assert.equal(applyBump("1.2.3", "patch"), "1.2.4");
  assert.throws(() => applyBump("1.2.3-rc.1", "patch"), /pre-release/u);
  // Every release after the last stable one moves at least one patch.
  assert.equal(upcomingVersion("0.3.0", ["docs: x"]), "0.3.1");
});

/** @param {"canary" | "next" | "nightly"} channel @param {string} date @param {number} sequence */
const prerelease = (channel, date, sequence) =>
  prereleaseVersion({ base: "0.4.0", channel, date, sequence });

void test("builds pre-release versions that sort before their stable release", () => {
  assert.equal(
    prerelease("nightly", "20261001", 2),
    "0.4.0-nightly.20261001.2",
  );
  assert.equal(prerelease("next", "", 1), "0.4.0-rc.1");
  assert.equal(prerelease("canary", "", 3), "0.4.0-canary.3");
  assert.throws(() => prerelease("canary", "", 0), /positive integer/u);
  assert.throws(() => prerelease("nightly", "2026-10-01", 1), /YYYYMMDD/u);
});

/** @param {string} root @param {string} message */
const commit = (root, message) =>
  runIsolatedGit({
    arguments: ["commit", "--allow-empty", "--quiet", "-m", message],
    cwd: root,
  });

/** @param {string} root @param {string} tag */
const tag = (root, tag) =>
  runIsolatedGit({ arguments: ["tag", tag], cwd: root });

/** A repository released as v0.3.0, with one fix and two canaries since. */
const releasedRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-version-"));
  runIsolatedGit({ arguments: ["init", "--quiet"], cwd: root });
  // CI runners have no global Git identity.
  runIsolatedGit({
    arguments: ["config", "user.email", "tooling-test@example.invalid"],
    cwd: root,
  });
  runIsolatedGit({
    arguments: ["config", "user.name", "Maia tooling test"],
    cwd: root,
  });
  writeFileSync(join(root, "version.txt"), "0.3.0\n");
  commit(root, "feat: first release");
  tag(root, "v0.3.0");
  commit(root, "fix: after the release");
  tag(root, "v0.3.1-canary.1");
  tag(root, "v0.3.1-canary.2");
  // A pre-release tag of an unknown kind is not a stable release.
  tag(root, "v9.0.0-beta.1");
  return root;
};

void test("resolves each channel's next version from tags", (context) => {
  const root = releasedRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  assert.deepEqual(resolveRelease({ channel: "canary", date: "", root }), {
    channel: "canary",
    distTag: "canary",
    version: "0.3.1-canary.3",
  });
  assert.equal(
    resolveRelease({ channel: "nightly", date: "20261001", root }).version,
    "0.3.1-nightly.20261001.1",
  );
  assert.deepEqual(resolveRelease({ channel: "stable", date: "", root }), {
    channel: "stable",
    distTag: "latest",
    version: "0.3.1",
  });
});

void test("moves every channel to the next minor after a feature", (context) => {
  const root = releasedRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  commit(root, "feat(cli): new command");
  assert.equal(
    resolveRelease({ channel: "canary", date: "", root }).version,
    "0.4.0-canary.1",
  );
  assert.equal(
    resolveRelease({ channel: "next", date: "", root, sequence: 4 }).version,
    "0.4.0-rc.4",
  );
});
