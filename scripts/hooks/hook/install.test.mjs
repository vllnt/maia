import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  classifyHooksPath,
  describeHooksPath,
  describeInstallation,
  ensureHooks,
  inspectHooksPath,
} from "./install.mjs";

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

void test("skips while any repository-local Git variable is set", (context) => {
  const base = createBase(context);
  const root = createRepository(join(base, "repository"));
  ["GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"].forEach((name) => {
    assert.deepEqual(
      ensure(root, { [name]: join(base, "other.git") }),
      { reason: "a Git command is running", status: "skipped" },
      name,
    );
  });
  assert.throws(() => hooksPath(root));
});

/** A clone with one commit and a linked worktree. @param {string} base */
const createClone = (base) => {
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
  return { linked, primary };
};

/** @param {string} root @param {string} path */
const setHooksPath = (root, path) => {
  runIsolatedGit({
    arguments: ["config", "--local", "core.hooksPath", path],
    cwd: root,
  });
};

void test("a linked worktree enables the hooks for the whole clone", (context) => {
  const { linked, primary } = createClone(createBase(context));
  assert.deepEqual(ensure(linked), { status: "configured" });
  assert.equal(hooksPath(primary), ".githooks");
  assert.deepEqual(ensure(primary), { status: "installed" });
});

void test("replaces an absolute path to one worktree's hooks with the relative one", (context) => {
  const { linked, primary } = createClone(createBase(context));
  [
    join(primary, ".githooks"),
    `${join(linked, ".githooks")}/`,
    // A removed worktree below the clone, as agent tools create them.
    join(primary, ".claude", "worktrees", "removed", ".githooks"),
  ].forEach((pinned) => {
    setHooksPath(primary, pinned);
    const installation = ensure(linked);
    assert.deepEqual(installation, { previous: pinned, status: "repaired" });
    assert.equal(hooksPath(primary), ".githooks");
    assert.match(
      describeInstallation(installation),
      /pinned every worktree to one checkout's hooks; it is now \.githooks/u,
    );
  });
  setHooksPath(primary, "./.githooks");
  assert.deepEqual(ensure(primary), { status: "installed" });
});

void test("keeps a foreign absolute hooks path and names it for the doctor", (context) => {
  const base = createBase(context);
  const { primary } = createClone(base);
  const foreign = join(base, "elsewhere", ".githooks");
  setHooksPath(primary, foreign);
  assert.deepEqual(ensure(primary), {
    reason: `core.hooksPath is ${foreign}`,
    status: "kept",
  });
  assert.equal(hooksPath(primary), foreign);
  const inspected = inspectHooksPath({ isolatedGit: true, root: primary });
  assert.deepEqual(inspected, { configured: foreign, kind: "foreign" });
  assert.match(describeHooksPath(inspected), /a foreign hooks path/u);
});

const worktrees = ["/clone", "/elsewhere/linked"];
/** @type {ReadonlyArray<readonly [string, string]>} */
const cases = [
  ["", "unset"],
  [".githooks", "repository"],
  [".githooks/", "repository"],
  ["custom-hooks", "foreign"],
  ["/clone/.githooks", "pinned"],
  ["/elsewhere/linked/.githooks/", "pinned"],
  ["/clone/.claude/worktrees/gone/.githooks", "pinned"],
  ["/clone/hooks", "foreign"],
  ["/clone-other/.githooks", "foreign"],
  ["/other/.githooks", "foreign"],
];

void test("classifies hooks paths without Git", () => {
  assert.deepEqual(
    cases.map(([configured]) => [
      configured,
      classifyHooksPath({ cloneRoot: "/clone", configured, worktrees }),
    ]),
    cases,
  );
  assert.equal(
    classifyHooksPath({
      configured: "/clone/.claude/worktrees/gone/.githooks",
      worktrees,
    }),
    "foreign",
    "without the clone root only worktrees count",
  );
  assert.equal(
    describeHooksPath({ configured: "", kind: "unset" }),
    "not set; hooks do not run",
  );
  assert.match(
    describeHooksPath({ configured: "/clone/main/.githooks", kind: "pinned" }),
    /pins every worktree to that checkout's hooks/u,
  );
});
