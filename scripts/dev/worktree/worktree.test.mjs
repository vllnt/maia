import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { runIsolatedGit } from "../../lib/process.mjs";
import { gitFixtureInjectedEnvironmentEntries } from "../../lib/testing/git-fixture-environment.mjs";
import { readIsolation } from "../isolation.mjs";
import {
  labDirectories,
  labLock,
  planLab,
  writeLab,
} from "../lab/nodes/record.mjs";

import { hashedPortSlot, portSlotCount } from "./ports.mjs";
import {
  adoptWorktree,
  createWorktree,
  listWorktrees,
  parseWorktreeArguments,
  removeWorktree,
  worktreeExports,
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
  git(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
};

/** @param {string} sandbox */
const sandboxDirectories = (sandbox) => ({
  anchors: { runtime: sandbox, state: sandbox },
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
 * @param {Readonly<{ directories: import("../isolation.mjs").ProfileDirectories; root: string }>} sandbox
 * @param {boolean} force
 * @param {(path: string) => string | undefined} [verify]
 */
const removeAlpha = (sandbox, force, verify) =>
  removeWorktree({
    force,
    locate: () => sandbox.directories,
    name: "alpha",
    root: sandbox.root,
    ...(verify === undefined ? {} : { verify }),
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

/** @param {string} path @returns {string} */
const head = (path) => git(path, ["rev-parse", "HEAD"]).trim();

void test("branches from origin/main, not HEAD, unless --base names a ref", () => {
  const sandbox = createSandbox();
  try {
    const remote = head(sandbox.root);
    git(sandbox.root, [
      "commit",
      "--allow-empty",
      "--quiet",
      "--message",
      "local work",
    ]);
    const local = head(sandbox.root);
    assert.notEqual(local, remote);
    assert.equal(head(sandbox.create("alpha").path), remote);
    assert.equal(head(sandbox.create("beta", { base: "HEAD" }).path), local);
  } finally {
    sandbox.cleanup();
  }
});

void test("asks for a fetch when the base ref is missing", () => {
  const sandbox = createSandbox();
  try {
    git(sandbox.root, ["update-ref", "-d", "refs/remotes/origin/main"]);
    assert.throws(
      () => sandbox.create("alpha"),
      /origin\/main was not found; run git fetch origin or pass --base <ref>/u,
    );
    assert.throws(
      () => sandbox.create("alpha", { base: "no-such-ref" }),
      /no-such-ref was not found/u,
    );
    assert.equal(listWorktrees(sandbox.root).length, 1);
    assert.equal(sandbox.create("alpha", { base: "HEAD" }).branch, "wt/alpha");
  } finally {
    sandbox.cleanup();
  }
});

/**
 * The files and directories under `path` that group or others can write. The
 * walk skips symlinks and never follows them.
 * @param {string} path @returns {ReadonlyArray<string>}
 */
const writableByOthers = (path) => {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink()) return [];
  return [
    ...((stats.mode & 0o022) === 0 ? [] : [path]),
    ...(stats.isDirectory()
      ? readdirSync(path).flatMap((name) => writableByOthers(join(path, name)))
      : []),
  ];
};

/** @param {string} path */
const modeOf = (path) => statSync(path).mode & 0o777;

/**
 * An install that copies files with modes of its own, as pnpm copies from a
 * store whose files hold the group write bit, and writes into the shared cache.
 * @param {string} worktree
 */
const copyingInstall = (worktree) => {
  const modules = join(worktree, "node_modules", "pkg");
  mkdirSync(modules, { recursive: true });
  [
    [join(modules, "index.js"), 0o666],
    [join(modules, "tool"), 0o775],
    [join(worktree, ".cache", "turbo", "entry"), 0o666],
  ].forEach(([path, mode]) => {
    writeFileSync(String(path), "x\n");
    chmodSync(String(path), Number(mode));
  });
};

void test("leaves no group- or world-writable file under a umask of 0002", () => {
  const sandbox = createSandbox();
  const caller = process.umask(0o002);
  try {
    const { path } = sandbox.create("alpha", { install: copyingInstall });
    assert.deepEqual(writableByOthers(path), []);
    assert.equal(modeOf(join(path, "node_modules/pkg/index.js")), 0o644);
    assert.equal(modeOf(join(path, "node_modules/pkg/tool")), 0o755);
    assert.equal(
      modeOf(join(sandbox.environment.MAIA_DEV_TURBO_CACHE, "entry")),
      0o666,
      "the shared cache behind the link is not this worktree's to change",
    );
    assert.equal(
      git(path, ["status", "--porcelain", "--untracked-files=normal"]),
      "",
    );
  } finally {
    process.umask(caller);
    sandbox.cleanup();
  }
});

/**
 * A worktree as another tool makes one: plain `git worktree add` under a
 * umask of 0002, then a build that fills a private Turborepo cache.
 * @param {string} sandbox @param {string} root
 */
const addPlainWorktree = (sandbox, root) => {
  const path = join(sandbox, "plain");
  git(root, ["worktree", "add", "--quiet", "-b", "plain", path]);
  const cache = join(path, ".cache", "turbo");
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, "private-entry"), "private\n");
  writeFileSync(join(cache, "both-entry"), "private\n");
  return { cache, path };
};

void test("adopt links the shared cache and keeps a private cache's entries", () => {
  const sandbox = createSandbox();
  try {
    const { environment, root, sandbox: directory } = sandbox;
    const shared = environment.MAIA_DEV_TURBO_CACHE;
    mkdirSync(shared);
    writeFileSync(join(shared, "both-entry"), "shared\n");
    const { cache, path } = addPlainWorktree(directory, root);
    const adopted = adoptWorktree({ environment, install: () => [], path });
    const { isolation } = adopted;
    assert.deepEqual(adopted, { cache: shared, isolation, path });
    assert.equal(isolation?.adopted, true);
    assert.match(isolation.profile, /^dev-plain-[0-9a-f]{6}$/u);
    assert.equal(readlinkSync(cache), shared);
    assert.equal(
      readFileSync(join(shared, "private-entry"), "utf8"),
      "private\n",
    );
    assert.equal(
      readFileSync(join(shared, "both-entry"), "utf8"),
      "shared\n",
      "an entry the shared cache already holds is not replaced",
    );
    adoptWorktree({ environment, install: () => [], path });
    assert.equal(readlinkSync(cache), shared, "a second adopt changes nothing");
    assert.deepEqual(readIsolation(path), isolation);
  } finally {
    sandbox.cleanup();
  }
});

void test("adopt replaces a node_modules link to another checkout with its own install, leaving the other checkout's untouched", () => {
  const sandbox = createSandbox();
  try {
    const { environment, root, sandbox: directory } = sandbox;
    const shared = join(root, "node_modules");
    mkdirSync(shared);
    writeFileSync(join(shared, ".modules.yaml"), "shared\n");
    const { path } = addPlainWorktree(directory, root);
    symlinkSync(shared, join(path, "node_modules"));
    /** @type {Array<boolean>} */
    const presentAtInstall = [];
    adoptWorktree({
      environment,
      install: (worktree) => {
        presentAtInstall.push(existsSync(join(worktree, "node_modules")));
        copyingInstall(worktree);
      },
      path,
    });
    assert.deepEqual(presentAtInstall, [false], "the link goes first");
    assert.equal(lstatSync(join(path, "node_modules")).isDirectory(), true);
    assert.equal(
      readFileSync(join(shared, ".modules.yaml"), "utf8"),
      "shared\n",
    );
    assert.deepEqual(readdirSync(shared), [".modules.yaml"]);
  } finally {
    sandbox.cleanup();
  }
});

void test("never removes, and never counts by name, a worktree it adopted", () => {
  const sandbox = createSandbox();
  try {
    const { environment, root, sandbox: directory } = sandbox;
    const { path } = addPlainWorktree(directory, root);
    adoptWorktree({ environment, install: () => [], path });
    assert.throws(
      () => removeWorktree({ force: true, name: "plain", root }),
      /No dev worktree named "plain"/u,
    );
    assert.equal(existsSync(path), true);
    assert.doesNotThrow(() => sandbox.create("plain"));
    assert.deepEqual(
      listWorktrees(root).map(({ isolation }) => isolation?.adopted),
      [undefined, true, undefined],
    );
  } finally {
    sandbox.cleanup();
  }
});

void test("adopt leaves no group- or world-writable file under a umask of 0002", () => {
  const sandbox = createSandbox();
  const caller = process.umask(0o002);
  try {
    const { environment, root, sandbox: directory } = sandbox;
    const { path } = addPlainWorktree(directory, root);
    assert.notDeepEqual(writableByOthers(path), []);
    adoptWorktree({ environment, install: copyingInstall, path });
    assert.deepEqual(writableByOthers(path), []);
    assert.equal(modeOf(join(path, "node_modules/pkg/tool")), 0o755);
    assert.equal(
      modeOf(join(environment.MAIA_DEV_TURBO_CACHE, "entry")),
      0o666,
      "the shared cache behind the link is not this worktree's to change",
    );
    assert.equal(
      git(path, ["status", "--porcelain", "--untracked-files=normal"]),
      "",
    );
  } finally {
    process.umask(caller);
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

void test("keeps a folder a linked Session temporary tree points to", () => {
  const sandbox = createSandbox();
  try {
    sandbox.create("alpha");
    const outside = join(sandbox.sandbox, "outside", profileHash);
    mkdirSync(outside, { recursive: true });
    mkdirSync(sandbox.directories.runtime, { recursive: true });
    symlinkSync(
      join(sandbox.sandbox, "outside"),
      join(sandbox.sandbox, "runtime", "ct"),
    );
    const result = removeAlpha(sandbox, false);
    assert.equal(existsSync(outside), true);
    assert.equal(result.removed.includes(outside), false);
  } finally {
    sandbox.cleanup();
  }
});

void test("keeps a state folder reached through a link at any level below its anchor", () => {
  const sandbox = createSandbox();
  try {
    sandbox.create("alpha");
    const outside = join(sandbox.sandbox, "outside");
    const linkedLevel = join(outside, "state", profileHash);
    const linkedLeaf = join(outside, "observability", profileHash);
    [linkedLevel, linkedLeaf].forEach((path) => {
      mkdirSync(path, { recursive: true });
    });
    symlinkSync(join(outside, "state"), join(sandbox.sandbox, "state"));
    const { observability } = sandbox.directories;
    mkdirSync(dirname(observability));
    symlinkSync(linkedLeaf, observability);
    const result = removeAlpha(sandbox, false);
    assert.deepEqual(result.removed, []);
    assert.equal(existsSync(linkedLevel), true);
    assert.equal(existsSync(linkedLeaf), true);
  } finally {
    sandbox.cleanup();
  }
});

void test("cleans through a linked anchor, which the user configured", () => {
  const sandbox = createSandbox();
  try {
    sandbox.create("alpha");
    const real = join(sandbox.sandbox, "real-home");
    const linkedHome = join(sandbox.sandbox, "linked-home");
    mkdirSync(join(real, "state", profileHash), { recursive: true });
    symlinkSync(real, linkedHome);
    const linked = {
      ...sandbox.directories,
      anchors: { runtime: sandbox.sandbox, state: linkedHome },
      state: join(linkedHome, "state", profileHash),
    };
    const result = removeWorktree({
      force: false,
      locate: () => linked,
      name: "alpha",
      root: sandbox.root,
    });
    assert.deepEqual(result.removed, [linked.state]);
    assert.equal(existsSync(join(real, "state", profileHash)), false);
  } finally {
    sandbox.cleanup();
  }
});

void test("keeps the folders a linked runtime root points to", () => {
  const sandbox = createSandbox();
  try {
    sandbox.create("alpha");
    const outside = join(sandbox.sandbox, "outside");
    const folders = [
      join(outside, profileHash),
      join(outside, "ct", profileHash),
    ];
    folders.forEach((path) => {
      mkdirSync(path, { recursive: true });
    });
    symlinkSync(outside, join(sandbox.sandbox, "runtime"));
    const result = removeAlpha(sandbox, false);
    folders.forEach((path) => {
      assert.equal(existsSync(path), true, path);
    });
    assert.equal(result.removed.length <= 2, true);
  } finally {
    sandbox.cleanup();
  }
});

void test("verifies last, and lets Git refuse a file that arrives after every check", () => {
  const sandbox = createSandbox();
  try {
    const created = sandbox.create("alpha");
    const notes = join(created.path, "notes.txt");
    /** @returns {string | undefined} */
    const veto = () => {
      assert.throws(() => labLock(created.path), /Another lab command holds/u);
      return "it changed";
    };
    assert.throws(() => removeAlpha(sandbox, false, veto), /it changed/u);
    assert.equal(existsSync(created.path), true, "a failed verify keeps it");
    /** @returns {string | undefined} */
    const arrive = () => {
      writeFileSync(notes, "work\n");
      return;
    };
    assert.throws(
      () => removeAlpha(sandbox, false, arrive),
      /modified or untracked files/u,
    );
    assert.equal(existsSync(notes), true, "Git kept the late file");
    assert.equal(removeAlpha(sandbox, true).path, created.path);
    assert.equal(existsSync(created.path), false, "--force still removes it");
  } finally {
    sandbox.cleanup();
  }
});

void test("keeps a worktree whose dev Node runs or may run, before any verify", (context) => {
  const sandbox = createSandbox();
  const cwd = process.cwd();
  const verify = context.mock.fn();
  try {
    const created = sandbox.create("alpha");
    const { runtime } = sandbox.directories;
    mkdirSync(runtime, { recursive: true });
    const descriptor = join(runtime, "connection.json");
    writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
    assert.throws(() => removeAlpha(sandbox, true, verify), /still runs/u);
    rmSync(descriptor);
    mkdirSync(join(runtime, "instance.lock"));
    assert.throws(
      () => removeAlpha(sandbox, false, verify),
      /starting or crashed/u,
    );
    process.chdir(created.path);
    assert.throws(() => removeAlpha(sandbox, true, verify), /Leave .* before/u);
    process.chdir(cwd);
    assert.equal(verify.mock.callCount(), 0, "a refusal comes before verify");
    assert.equal(removeAlpha(sandbox, true).path, created.path);
  } finally {
    process.chdir(cwd);
    sandbox.cleanup();
  }
});

/** @param {string} directory */
const lockedAt = (directory) => join(directory, "instance.lock");

/** @param {string} root @param {string} temporary */
const twoNodeLab = (root, temporary) =>
  planLab({ count: 2, root, tmpdir: temporary });

/**
 * An `alpha` worktree with a two-Node lab record and a runtime directory per
 * lab Node under the sandbox; `remove` judges it as `dev:worktree remove` does.
 * @param {Readonly<{ create: (name: string) => Readonly<{ path: string }>; directories: import("../isolation.mjs").ProfileDirectories; root: string; sandbox: string }>} sandbox
 */
const stageLab = (sandbox) => {
  const created = sandbox.create("alpha");
  const { path: root } = created;
  const lab = twoNodeLab(root, sandbox.sandbox);
  writeLab(root, lab);
  const runtimes = lab.nodes.map((node) => labDirectories(node, lab).runtime);
  runtimes.forEach((path) => {
    mkdirSync(path, { recursive: true });
  });
  return {
    created,
    /** @param {boolean} force */
    remove: (force) =>
      removeWorktree({
        force,
        locate: () => sandbox.directories,
        name: "alpha",
        root: sandbox.root,
      }),
    runtimes,
  };
};

void test("keeps a worktree whose lab Node runs, even with --force", () => {
  const sandbox = createSandbox();
  try {
    const { created, remove, runtimes } = stageLab(sandbox);
    writeFileSync(
      join(runtimes[1] ?? "", "connection.json"),
      JSON.stringify({ pid: process.pid }),
    );
    assert.throws(() => remove(true), /lab Node 2 .* is running/u);
    assert.equal(existsSync(created.path), true);
  } finally {
    sandbox.cleanup();
  }
});

void test("keeps a worktree whose lab Node may be starting, unless forced", () => {
  const sandbox = createSandbox();
  try {
    const { created, remove, runtimes } = stageLab(sandbox);
    mkdirSync(lockedAt(runtimes[1] ?? ""));
    assert.throws(() => remove(false), /lab Node 2 .* is unknown/u);
    assert.equal(existsSync(created.path), true);
    assert.equal(remove(true).path, created.path);
  } finally {
    sandbox.cleanup();
  }
});

void test("keeps a worktree whose second lab Node runs while the first is unknown, even with --force", () => {
  const sandbox = createSandbox();
  try {
    const { created, remove, runtimes } = stageLab(sandbox);
    mkdirSync(lockedAt(runtimes[0] ?? ""));
    writeFileSync(
      join(runtimes[1] ?? "", "connection.json"),
      JSON.stringify({ pid: process.pid }),
    );
    assert.throws(() => remove(true), /lab Node 2 .* is running/u);
    assert.equal(existsSync(created.path), true);
  } finally {
    sandbox.cleanup();
  }
});

void test("removes the runtime directory of every lab Node with a stopped worktree", () => {
  const sandbox = createSandbox();
  try {
    const { created, remove, runtimes } = stageLab(sandbox);
    const result = remove(false);
    runtimes.forEach((path) => {
      assert.ok(result.removed.includes(path), path);
      assert.equal(existsSync(path), false, path);
    });
    assert.equal(existsSync(created.path), false);
  } finally {
    sandbox.cleanup();
  }
});

void test("keeps a worktree while a lab command holds the lab lock", () => {
  const sandbox = createSandbox();
  try {
    const { created, remove } = stageLab(sandbox);
    const release = labLock(created.path);
    assert.throws(() => remove(true), /Another lab command holds/u);
    assert.equal(existsSync(created.path), true);
    release();
    assert.equal(remove(false).path, created.path);
  } finally {
    sandbox.cleanup();
  }
});

void test("a lab record that fails to parse keeps the worktree without --force", () => {
  const sandbox = createSandbox();
  try {
    const created = sandbox.create("alpha");
    mkdirSync(join(created.path, ".cache", "dev", "lab"), { recursive: true });
    writeFileSync(join(created.path, ".cache", "dev", "lab", "lab.json"), "{");
    assert.throws(
      () => removeAlpha(sandbox, false),
      /lab Node record .* unknown/u,
    );
    assert.equal(removeAlpha(sandbox, true).path, created.path);
  } finally {
    sandbox.cleanup();
  }
});

void test("parses the worktree commands", () => {
  assert.deepEqual(parseWorktreeArguments(["list"]), { command: "list" });
  assert.deepEqual(parseWorktreeArguments(["adopt"]), { command: "adopt" });
  assert.deepEqual(parseWorktreeArguments(["env"]), { command: "env" });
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
    ["adopt", "x"],
    ["env", "x"],
  ].forEach((arguments_) => {
    assert.throws(
      () => parseWorktreeArguments(arguments_),
      /Usage|Unknown or incomplete/u,
    );
  });
});

void test("env prints the exports that give a plain maia the linked worktree's profile, and the main checkout refuses", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-worktree-env-"));
  const root = join(sandbox, "it's here");
  try {
    mkdirSync(join(sandbox, "admin"));
    mkdirSync(join(sandbox, "main", ".git"), { recursive: true });
    mkdirSync(root);
    writeFileSync(join(sandbox, "admin", "commondir"), ".\n");
    writeFileSync(join(root, ".git"), "gitdir: ../admin\n");
    const exports = worktreeExports(root, { ["MAIA_PROFILE"]: "default" });
    const shell = spawnSync(
      "/bin/sh",
      ["-c", `${exports}\nprintf '%s\\n' "$MAIA_PROFILE" "$MAIA_HOME"`],
      { encoding: "utf8", env: { ["PATH"]: "/usr/bin:/bin" } },
    );
    const [profile, home] = shell.stdout.split("\n");
    assert.match(String(profile), /^dev-it-s-here-[0-9a-f]{6}$/u);
    assert.equal(home, join(root, ".cache", "dev", "maia-home"));
    assert.equal(readIsolation(root)?.profile, profile);
    assert.throws(
      () => worktreeExports(join(sandbox, "main")),
      /not a linked worktree, so it has no dev profile/u,
    );
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});
