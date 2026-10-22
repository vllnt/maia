import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { gitFixtureInjectedEnvironmentEntries } from "../lib/git-fixture-environment.mjs";
import { runIsolatedGit } from "../lib/process.mjs";

import { readIsolation } from "./isolation.mjs";
import { hashedPortSlot, portSlotCount } from "./ports.mjs";
import {
  createWorktree,
  listWorktrees,
  parseWorktreeArguments,
  removeWorktree,
} from "./worktree.mjs";

const profileHash = "0123456789abcdef";

/**
 * The code under test runs Git with the user's configuration; keep global and
 * system configuration (hooks, signing) out of these fixtures.
 */
Object.assign(
  process.env,
  Object.fromEntries(gitFixtureInjectedEnvironmentEntries),
);

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) =>
  runIsolatedGit({ arguments: arguments_, cwd: root });

/** @param {string} root */
const initializeRepository = (root) => {
  mkdirSync(root);
  git(root, ["init", "--quiet", "--initial-branch=main"]);
  git(root, ["config", "user.email", "tooling-test@example.invalid"]);
  git(root, ["config", "user.name", "Maia tooling test"]);
  writeFileSync(join(root, ".gitignore"), ".cache/\nnode_modules/\n");
  writeFileSync(join(root, "README.md"), "fixture\n");
  git(root, ["add", "--all"]);
  git(root, ["commit", "--quiet", "--message", "before isolation"]);
  git(root, ["tag", "before-isolation"]);
  mkdirSync(join(root, "scripts", "dev"), { recursive: true });
  writeFileSync(join(root, "scripts", "dev", "isolation.mjs"), "export {};\n");
  git(root, ["add", "--all"]);
  git(root, ["commit", "--quiet", "--message", "isolation support"]);
};

/** @param {string} sandbox */
const sandboxDirectories = (sandbox) => ({
  hash: profileHash,
  observability: join(sandbox, "observability", profileHash),
  runtime: join(sandbox, "runtime", profileHash),
  state: join(sandbox, "state", profileHash),
});

const failingInstall = () => {
  throw new Error("install failed");
};

/**
 * A disposable repository whose shared cache and dev Node data live in the
 * sandbox, never in the real home.
 */
const createSandbox = () => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "maia-worktree-")));
  const root = join(sandbox, "repo");
  initializeRepository(root);
  const environment = { ["MAIA_DEV_TURBO_CACHE"]: join(sandbox, "shared") };
  /** @type {Array<string>} */
  const installs = [];
  return {
    cleanup: () => {
      rmSync(sandbox, { force: true, recursive: true });
    },
    /** @param {string} name @param {Readonly<Record<string, unknown>>} [extra] */
    create: (name, extra = {}) =>
      createWorktree({
        environment,
        install: (worktree) => {
          installs.push(worktree);
        },
        name,
        root,
        ...extra,
      }),
    directories: sandboxDirectories(sandbox),
    environment,
    installs,
    root,
    sandbox,
  };
};

/**
 * @param {Readonly<{ directories: import("./isolation.mjs").ProfileDirectories; root: string }>} sandbox
 * @param {boolean} force
 */
const removeAlpha = (sandbox, force) =>
  removeWorktree({
    force,
    locate: () => sandbox.directories,
    name: "alpha",
    root: sandbox.root,
  });

void test("creates an isolated worktree with a shared Turborepo cache", () => {
  const sandbox = createSandbox();
  try {
    const created = sandbox.create("alpha");
    assert.equal(
      created.path,
      join(sandbox.sandbox, "repo-worktrees", "alpha"),
    );
    assert.equal(created.branch, "wt/alpha");
    assert.deepEqual(sandbox.installs, [created.path]);
    assert.deepEqual(readIsolation(created.path), created.isolation);
    assert.match(created.isolation.profile, /^dev-alpha-[0-9a-f]{6}$/u);
    assert.equal(statSync(created.isolation.maiaHome).mode & 0o777, 0o700);
    const link = join(created.path, ".cache", "turbo");
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.equal(readlinkSync(link), sandbox.environment.MAIA_DEV_TURBO_CACHE);
    const listed = listWorktrees(sandbox.root);
    assert.equal(listed[1]?.isolation?.name, "alpha");
    assert.equal(listed[1]?.branch, "wt/alpha");
  } finally {
    sandbox.cleanup();
  }
});

/**
 * A worktree name whose default path hashes to the given slot, to force a
 * collision with the main checkout.
 * @param {string} sandbox @param {number} slot
 */
const nameHashingTo = (sandbox, slot) => {
  const name = Array.from(
    { length: 10_000 },
    (_, index) => `w${String(index)}`,
  ).find(
    (candidate) =>
      createHash("sha256")
        .update(join(sandbox, "repo-worktrees", candidate))
        .digest()
        .readUInt32BE(0) %
        portSlotCount ===
      slot,
  );
  if (name === undefined) throw new Error("No colliding name found.");
  return name;
};

void test("gives each dev worktree a port block no other checkout holds", () => {
  const sandbox = createSandbox();
  try {
    const main = hashedPortSlot(sandbox.root);
    const slots = [nameHashingTo(sandbox.sandbox, main), "beta", "gamma"].map(
      (name) => sandbox.create(name).isolation.portSlot,
    );
    assert.notEqual(slots[0], main, "a hash collision with main moves on");
    const all = [main, ...slots];
    assert.equal(new Set(all).size, all.length, all.join(","));
    assert.deepEqual(
      listWorktrees(sandbox.root)
        .flatMap(({ isolation }) =>
          isolation === undefined ? [] : [isolation.portSlot],
        )
        .toSorted((left, right) => left - right),
      slots.toSorted((left, right) => left - right),
    );
  } finally {
    sandbox.cleanup();
  }
});

void test("refuses name, branch and path collisions with a clear fix", () => {
  const sandbox = createSandbox();
  try {
    sandbox.create("alpha");
    assert.throws(() => sandbox.create("alpha"), /pick another name/u);
    git(sandbox.root, ["branch", "wt/beta"]);
    assert.throws(() => sandbox.create("beta"), /pass --branch wt\/beta/u);
    assert.equal(
      sandbox.create("beta", { branch: "wt/beta" }).branch,
      "wt/beta",
    );
    const occupied = join(sandbox.sandbox, "occupied");
    mkdirSync(occupied);
    assert.throws(
      () => sandbox.create("gamma", { path: occupied }),
      /already exists; pass --path/u,
    );
    assert.throws(() => sandbox.create("Bad Name"), /Invalid worktree name/u);
  } finally {
    sandbox.cleanup();
  }
});

void test("rolls back the worktree and its new branch when setup fails", () => {
  const sandbox = createSandbox();
  try {
    assert.throws(
      () => sandbox.create("alpha", { install: failingInstall }),
      /install failed/u,
    );
    assert.equal(
      existsSync(join(sandbox.sandbox, "repo-worktrees", "alpha")),
      false,
    );
    assert.equal(listWorktrees(sandbox.root).length, 1);
    assert.throws(
      () => sandbox.create("alpha", { base: "before-isolation" }),
      /predates dev worktree isolation/u,
    );
    assert.equal(listWorktrees(sandbox.root).length, 1);
    assert.doesNotThrow(() => sandbox.create("alpha"));
  } finally {
    sandbox.cleanup();
  }
});

void test("removes a clean worktree and its dev Node data but nothing shared", () => {
  const sandbox = createSandbox();
  try {
    const created = sandbox.create("alpha");
    const shared = join(sandbox.environment.MAIA_DEV_TURBO_CACHE, "entry");
    writeFileSync(shared, "cached");
    const { observability, runtime, state } = sandbox.directories;
    [observability, runtime, state].forEach((path) => {
      mkdirSync(path, { recursive: true });
    });
    git(sandbox.root, ["config", "status.showUntrackedFiles", "no"]);
    writeFileSync(join(created.path, "notes.txt"), "work\n");
    assert.throws(() => removeAlpha(sandbox, false), /uncommitted changes/u);
    rmSync(join(created.path, "notes.txt"));
    const result = removeAlpha(sandbox, false);
    assert.deepEqual(
      { branch: result.branch, path: result.path },
      { branch: "wt/alpha", path: created.path },
    );
    assert.deepEqual(result.removed, [state, observability, runtime]);
    assert.equal(existsSync(created.path), false);
    assert.equal(existsSync(shared), true);
    assert.throws(() => removeAlpha(sandbox, false), /No dev worktree/u);
  } finally {
    sandbox.cleanup();
  }
});

void test("keeps a worktree whose dev Node runs or may run", () => {
  const sandbox = createSandbox();
  const cwd = process.cwd();
  try {
    const created = sandbox.create("alpha");
    const { runtime } = sandbox.directories;
    mkdirSync(runtime, { recursive: true });
    const descriptor = join(runtime, "connection.json");
    writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
    assert.throws(() => removeAlpha(sandbox, true), /still runs/u);
    rmSync(descriptor);
    mkdirSync(join(runtime, "instance.lock"));
    assert.throws(() => removeAlpha(sandbox, false), /starting or crashed/u);
    process.chdir(created.path);
    assert.throws(() => removeAlpha(sandbox, true), /Leave .* before/u);
    process.chdir(cwd);
    assert.equal(removeAlpha(sandbox, true).path, created.path);
  } finally {
    process.chdir(cwd);
    sandbox.cleanup();
  }
});

void test("parses the worktree commands", () => {
  assert.deepEqual(parseWorktreeArguments(["list"]), { command: "list" });
  assert.deepEqual(
    parseWorktreeArguments(["create", "alpha", "--base", "main"]),
    { command: "create", name: "alpha", options: { base: "main" } },
  );
  assert.deepEqual(parseWorktreeArguments(["remove", "alpha", "--force"]), {
    command: "remove",
    force: true,
    name: "alpha",
  });
  [
    [],
    ["create"],
    ["create", "alpha", "--base"],
    ["remove", "alpha", "--base", "x"],
    ["list", "x"],
  ].forEach((arguments_) => {
    assert.throws(
      () => parseWorktreeArguments(arguments_),
      /Usage|Unknown or incomplete/u,
    );
  });
});
