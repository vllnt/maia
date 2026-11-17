import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { runIsolatedGit } from "../../lib/process.mjs";

import {
  acquireLock,
  assertLinkedWorktree,
  createFollowerIo,
  executableFor,
  FollowLockedError,
  loadState,
  prepareBuildWorktree,
  saveState,
  stopProcessGroup,
} from "./effects.mjs";
import {
  commitFile,
  createFixtureRepository,
} from "./fixtures/fixture-repo.mjs";
import { emptyState, parseFollowArguments } from "./rules.mjs";

/** @param {import("node:test").TestContext} t */
const sandboxFor = (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-follow-")));
  t.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  return root;
};

/** @param {string} directory */
const headOf = (directory) =>
  runIsolatedGit({ arguments: ["rev-parse", "HEAD"], cwd: directory }).trim();

/** The real side effects for a checkout and state directory, with the log kept. @param {Readonly<{ checkout: string; extra?: ReadonlyArray<string>; state?: string }>} where */
const ioFor = ({ checkout, extra = [], state }) => {
  /** @type {string[]} */
  const lines = [];
  const argv = [...(state === undefined ? [] : ["--state", state]), ...extra];
  const options = parseFollowArguments(argv, { checkout, platform: "linux" });
  return createFollowerIo(
    options,
    (line) => {
      lines.push(line);
    },
    () => false,
  );
};

/** @param {string} commit @returns {import("./rules.mjs").Release} */
const releaseOf = (commit) => ({
  builtAt: 0,
  commit,
  name: commit.slice(0, 12),
  tree: "T",
});

/** Polls until `read` returns something. @template T @param {() => T | undefined} read @param {number} [left] milliseconds @returns {Promise<T>} */
const eventually = async (read, left = 20_000) => {
  const value = read();
  if (value !== undefined) return value;
  if (left <= 0) throw new Error("timed out waiting for the process");
  await sleep(20);
  return eventually(read, left - 20);
};

/** The first process id in a file a shell wrote, once it has written it. @param {string} path */
const pidIn = (path) => {
  const pid = existsSync(path)
    ? Number.parseInt(readFileSync(path, "utf8"), 10)
    : Number.NaN;
  return Number.isInteger(pid) ? pid : undefined;
};

/** Whether any process of the group still exists. @param {number} pid */
const groupAlive = (pid) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Starts a fixture build that runs `command` and publishes `app`. @param {import("node:test").TestContext} t @param {string} command @param {string} [app] */
const startFixtureBuild = (t, command, app = "out/app") => {
  const root = sandboxFor(t);
  const checkout = join(root, "repo");
  const release = releaseOf(createFixtureRepository(checkout));
  const state = join(root, "state");
  const extra = ["--build-command", command, "--app", app];
  const io = ioFor({ checkout, extra, state });
  return { job: io.startBuild(release), release, state };
};

void test("builds only in a linked worktree of the followed checkout", (t) => {
  const root = sandboxFor(t);
  const checkout = join(root, "repo");
  const first = createFixtureRepository(checkout);
  const build = join(root, "state/build");
  assert.throws(() => {
    assertLinkedWorktree(checkout, build);
  }, /not a linked worktree/u);
  assert.throws(() => {
    assertLinkedWorktree(checkout, checkout);
  }, /not a linked worktree/u);
  mkdirSync(build, { recursive: true });
  assert.throws(() => {
    prepareBuildWorktree(checkout, build, first);
  }, /not a linked worktree/u);
  rmSync(build, { force: true, recursive: true });
  prepareBuildWorktree(checkout, build, first);
  assertLinkedWorktree(checkout, build);
  const other = join(root, "other");
  createFixtureRepository(other);
  assert.throws(() => {
    assertLinkedWorktree(other, build);
  }, /not a linked worktree/u);
});

void test("moves the build worktree to a commit and keeps ignored caches", (t) => {
  const root = sandboxFor(t);
  const checkout = join(root, "repo");
  const first = createFixtureRepository(checkout);
  const ignore = commitFile(checkout, ".gitignore", "cache/\n");
  const second = commitFile(checkout, "apps/client/screen.txt", "second\n");
  const build = join(root, "state/build");
  prepareBuildWorktree(checkout, build, first);
  assert.equal(headOf(build), first);
  mkdirSync(join(build, "cache"));
  writeFileSync(join(build, "cache/artifact"), "kept");
  prepareBuildWorktree(checkout, build, ignore);
  writeFileSync(join(build, "stray.txt"), "removed");
  writeFileSync(join(build, "apps/client/screen.txt"), "dirty");
  prepareBuildWorktree(checkout, build, second);
  assert.equal(headOf(build), second);
  assert.equal(existsSync(join(build, "stray.txt")), false);
  assert.equal(existsSync(join(build, "cache/artifact")), true);
  assert.equal(headOf(checkout), second, "the followed checkout is untouched");
});

void test("holds one lock per state directory and replaces a dead holder's", (t) => {
  const state = join(sandboxFor(t), "state");
  const release = acquireLock(state);
  assert.throws(() => acquireLock(state), FollowLockedError);
  release();
  assert.equal(existsSync(join(state, "lock")), false);
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  writeFileSync(join(state, "lock"), `${String(gone)}\n`);
  acquireLock(state)();
  assert.equal(existsSync(join(state, "lock")), false);
});

void test("saves state atomically and reads it back", (t) => {
  const state = join(sandboxFor(t), "state.json");
  assert.deepEqual(loadState(state), emptyState());
  const saved = {
    ...emptyState(),
    bad: { tree: { at: 1, commit: "c", reason: "r" } },
  };
  saveState(state, saved);
  assert.deepEqual(loadState(state), saved);
  assert.deepEqual(readdirSync(join(state, "..")), ["state.json"]);
  writeFileSync(state, "{}");
  assert.throws(() => loadState(state), /not a desktop-follow state/u);
});

void test("finds the executable of a file or a macOS app bundle", (t) => {
  const root = sandboxFor(t);
  const file = join(root, "maia-desktop");
  writeFileSync(file, "");
  assert.equal(executableFor(file), file);
  const bundle = join(root, "Maia.app");
  mkdirSync(join(bundle, "Contents/MacOS"), { recursive: true });
  assert.throws(() => executableFor(bundle), /no single executable/u);
  writeFileSync(join(bundle, "Contents/MacOS/Maia"), "");
  chmodSync(join(bundle, "Contents/MacOS/Maia"), 0o755);
  assert.equal(executableFor(bundle), join(bundle, "Contents/MacOS/Maia"));
  writeFileSync(join(bundle, "Contents/MacOS/Helper"), "");
  assert.throws(() => executableFor(bundle), /no single executable/u);
});

void test("names a source tree by what the Desktop build reads", (t) => {
  const checkout = join(sandboxFor(t), "repo");
  const first = createFixtureRepository(checkout);
  const unrelated = commitFile(checkout, "packages/unrelated/notes.txt", "n\n");
  const shared = commitFile(checkout, "packages/shared/shared.txt", "s\n");
  const screen = commitFile(checkout, "apps/client/screen.txt", "s\n");
  const io = ioFor({ checkout });
  assert.equal(io.resolveCommit("main"), screen);
  assert.throws(() => io.resolveCommit("nope"), /git rev-parse failed/u);
  assert.equal(io.sourceTree(unrelated), io.sourceTree(first));
  assert.notEqual(io.sourceTree(shared), io.sourceTree(first));
  assert.notEqual(io.sourceTree(screen), io.sourceTree(shared));
});

void test("removes release directories by name and nothing else", (t) => {
  const root = sandboxFor(t);
  const state = join(root, "state");
  const io = ioFor({ checkout: root, state });
  ["abc123def456", "keep-me"].forEach((name) => {
    mkdirSync(join(state, "releases", name), { recursive: true });
  });
  io.removeRelease("abc123def456");
  io.removeRelease("keep-me");
  io.removeRelease("../state");
  assert.deepEqual(readdirSync(join(state, "releases")), ["keep-me"]);
  assert.equal(existsSync(state), true);
});

void test("adopts a process only while its command line names the release", (t) => {
  const root = sandboxFor(t);
  // Long enough that a `ps` which cuts command lines at a screen width would lose the release name.
  const state = join(root, "s".repeat(150), "t".repeat(150), "state");
  const io = ioFor({ checkout: root, state });
  const release = {
    builtAt: 0,
    commit: "abc123def456",
    name: "abc123def456",
    tree: "T",
  };
  assert.equal(io.adopt(process.pid, release), undefined, "not the release");
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  assert.equal(io.adopt(gone, release), undefined, "no longer running");
  const child = spawn(process.execPath, [
    "-e",
    "setInterval(() => {}, 1e6)",
    join(state, "releases", release.name),
  ]);
  t.after(() => child.kill("SIGKILL"));
  const owned = io.adopt(/** @type {number} */ (child.pid), release);
  assert.equal(owned?.pid, child.pid);
  assert.equal(owned?.exit(), undefined);
});

void test("stops a process group that ignores SIGTERM, and settles only once it is gone", async (t) => {
  const child = spawn(
    "/bin/sh",
    ["-c", 'trap "" TERM; echo ready; while :; do sleep 0.1; done'],
    { detached: true, stdio: ["ignore", "pipe", "ignore"] },
  );
  const pid = /** @type {number} */ (child.pid);
  t.after(() => {
    if (groupAlive(pid)) process.kill(-pid, "SIGKILL");
  });
  await new Promise((resolve) => child.stdout.once("data", resolve));
  const started = Date.now();
  await stopProcessGroup(pid, 300);
  assert.ok(Date.now() - started >= 200, "SIGTERM was ignored, so it waited");
  assert.equal(groupAlive(pid), false);
  await stopProcessGroup(pid, 300);
});

void test("cancelling a build settles only after its process group has exited", async (t) => {
  const { job, state } = startFixtureBuild(
    t,
    `trap 'sleep 0.5; exit 0' TERM; echo $$ > ../build.pid; while :; do sleep 0.1; done`,
  );
  const pid = await eventually(() => pidIn(join(state, "build.pid")));
  const started = Date.now();
  await job.cancel();
  assert.ok(Date.now() - started >= 400, "it waited for the slow exit");
  assert.equal(groupAlive(pid), false, "no process of the build is left");
});

void test("a build a signal ended is transient; one that failed is the source's fault", async (t) => {
  const cases = /** @type {const} */ ([
    ["kill -9 $$", true],
    ["sh -c 'kill -9 $$'; exit $?", true],
    ["exit 3", false],
    ["exit 0", false],
  ]);
  const outcomes = await Promise.all(
    cases.map(([command]) => {
      const { job } = startFixtureBuild(t, command);
      return eventually(() => job.result());
    }),
  );
  assert.deepEqual(
    outcomes.map((outcome) => !outcome.ok && outcome.transient === true),
    cases.map(([, transient]) => transient),
  );
  assert.ok(outcomes.every((outcome) => !outcome.ok));
});

const COMMIT = '"$MAIA_DESKTOP_BUILD_COMMIT"';
const MAC_BUNDLE = "mkdir -p out/Maia.app/Contents/MacOS";

/** Build commands that leave an app, and whether the follower publishes it. @type {ReadonlyArray<readonly [command: string, app: string, published: boolean]>} */
const APP_CASES = [
  ["mkdir -p out && echo stale > out/app", "out/app", false],
  [`mkdir -p out && echo ${COMMIT} > out/app`, "out/app", true],
  [
    `${MAC_BUNDLE} && echo ${COMMIT} > out/Maia.app/Contents/Info.plist && echo stale > out/Maia.app/Contents/MacOS/Maia`,
    "out/Maia.app",
    false,
  ],
  [
    `${MAC_BUNDLE} && echo ${COMMIT} > out/Maia.app/Contents/MacOS/Maia`,
    "out/Maia.app",
    true,
  ],
];

/** @param {import("node:test").TestContext} t @param {readonly [string, string, boolean]} appCase */
const checkAppCase = async (t, [command, app, published]) => {
  const { job, release, state } = startFixtureBuild(t, command, app);
  const outcome = await eventually(() => job.result());
  assert.equal(outcome.ok, published, command);
  assert.equal(
    existsSync(join(state, "releases", release.name)),
    published,
    command,
  );
  if (!outcome.ok) {
    assert.equal(outcome.transient, true, "another build wrote it");
    assert.ok(outcome.reason.includes(release.name), outcome.reason);
  }
};

void test("publishes an app only when it carries the release's commit, else treats the build as transient", async (t) => {
  await Promise.all(APP_CASES.map((appCase) => checkAppCase(t, appCase)));
});

void test("publishes a build that cargo wrote to the shared target directory", async (t) => {
  const shared = join(sandboxFor(t), "cargo-target");
  const command = `mkdir -p "${shared}/release" && echo "built $MAIA_DESKTOP_BUILD_COMMIT" > "${shared}/release/maia-desktop"`;
  const app = join(shared, "release/maia-desktop");
  const { job, release, state } = startFixtureBuild(t, command, app);
  assert.deepEqual(await eventually(() => job.result()), { ok: true });
  assert.equal(
    readFileSync(join(state, "releases", release.name, "maia-desktop"), "utf8"),
    `built ${release.commit}\n`,
  );
  assert.equal(
    existsSync(join(state, "build/apps/desktop/src-tauri/target")),
    false,
    "the build worktree has no target directory of its own",
  );
});
