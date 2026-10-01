import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import { describeInstallation, ensureHooks } from "./install.mjs";

/** @param {import("node:test").TestContext} context */
const createBase = (context) => {
  const base = mkdtempSync(join(tmpdir(), "maia-hook-install-"));
  context.after(() => {
    rmSync(base, { force: true, recursive: true });
  });
  return base;
};

/** @param {string} root */
const createRepository = (root) => {
  mkdirSync(root, { recursive: true });
  initializeFixtureRepository(root);
  return root;
};

/** @param {string} root */
const hooksPath = (root) =>
  runIsolatedGit({
    arguments: ["config", "--get", "core.hooksPath"],
    cwd: root,
  }).trim();

/** @param {string} root @param {Readonly<NodeJS.ProcessEnv>} [environment] */
const ensure = (root, environment = {}) =>
  ensureHooks({ environment, isolatedGit: true, root });

void test("enables the hooks once, then leaves them alone", (context) => {
  const root = createRepository(join(createBase(context), "repository"));
  assert.deepEqual(ensure(root), { status: "configured" });
  assert.equal(hooksPath(root), ".githooks");
  assert.deepEqual(ensure(root), { status: "installed" });
  assert.match(
    describeInstallation({ status: "configured" }),
    /core\.hooksPath=\.githooks/u,
  );
  assert.equal(describeInstallation({ status: "installed" }), "");
  assert.equal(
    describeInstallation({
      reason: "CI needs no Git hooks",
      status: "skipped",
    }),
    "",
  );
});

void test("keeps a hooks path someone chose", (context) => {
  const root = createRepository(join(createBase(context), "repository"));
  runIsolatedGit({
    arguments: ["config", "--local", "core.hooksPath", "custom-hooks"],
    cwd: root,
  });
  const installation = ensure(root);
  assert.deepEqual(installation, {
    reason: "core.hooksPath is custom-hooks",
    status: "kept",
  });
  assert.equal(hooksPath(root), "custom-hooks");
  assert.match(describeInstallation(installation), /pnpm dev:setup/u);
});

void test("skips CI, running Git commands and checkouts inside another repository", (context) => {
  const base = createBase(context);
  const root = createRepository(join(base, "repository"));
  assert.deepEqual(ensure(root, { ["CI"]: "true" }), {
    reason: "CI needs no Git hooks",
    status: "skipped",
  });
  const underGit = ensure(root, { ["GIT_DIR"]: join(base, "other.git") });
  assert.deepEqual(underGit, {
    reason: "a Git command is running",
    status: "skipped",
  });
  assert.match(describeInstallation(underGit), /pnpm dev:setup once it ends/u);
  assert.throws(() => hooksPath(root));
  const plain = join(base, "plain");
  mkdirSync(plain);
  const nested = join(root, "unpacked");
  mkdirSync(nested);
  [plain, nested].forEach((directory) => {
    assert.deepEqual(ensure(directory), {
      reason: "not a Git checkout of its own",
      status: "skipped",
    });
  });
  assert.throws(() => hooksPath(root));
});

void test("a linked worktree enables the hooks for the whole clone", (context) => {
  const base = createBase(context);
  const primary = createRepository(join(base, "primary"));
  runIsolatedGit({
    arguments: ["commit", "--allow-empty", "--quiet", "--message", "base"],
    cwd: primary,
    environment: {
      ["GIT_AUTHOR_EMAIL"]: "tooling-test@example.invalid",
      ["GIT_AUTHOR_NAME"]: "Maia tooling test",
      ["GIT_COMMITTER_EMAIL"]: "tooling-test@example.invalid",
      ["GIT_COMMITTER_NAME"]: "Maia tooling test",
    },
  });
  const linked = join(base, "linked");
  runIsolatedGit({
    arguments: ["worktree", "add", "--quiet", "-b", "linked", linked],
    cwd: primary,
  });
  assert.deepEqual(ensure(linked), { status: "configured" });
  assert.equal(hooksPath(primary), ".githooks");
  assert.deepEqual(ensure(primary), { status: "installed" });
});
