import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import test, { mock } from "node:test";
import { pathToFileURL } from "node:url";

import { repositoryRoot } from "./environment.mjs";
import {
  assertWorktreeName,
  checkoutPorts,
  createProfileName,
  developmentDirectories,
  developmentNodeState,
  developmentProfilePattern,
  developmentRuntime,
  ensureIsolation,
  ensureMaiaHome,
  forgetProfile,
  isolatedCliEnvironment,
  isolatedEnvironment,
  isolatedMaiaHome,
  isolationPath,
  isOwnedProfileDirectory,
  nodeState,
  orphanProfiles,
  profileDirectories,
  readIsolation,
  userRuntime,
  writeIsolation,
} from "./isolation.mjs";
import { hashedPortSlot, portBlock, portSlotCount } from "./worktree/ports.mjs";

const profile = "dev-alpha-0a1b2c";

const osAnchor = userRuntime.anchor;
/** The user's runtime folder stands in for the OS's, in the variable the Node reads. */
const userAnchor = mock.method(userRuntime, "anchor", () => "/user/runtime");
const runtime = {
  [process.platform === "linux" ? "XDG_RUNTIME_DIR" : "TMPDIR"]:
    "/user/runtime",
};

void test("starts and looks up a dev Node under the user's runtime folder, whatever the shell names", () => {
  const isolation = {
    maiaHome: "/tmp/maia-home",
    name: "alpha",
    portSlot: 3,
    profile,
    schemaVersion: /** @type {const} */ (1),
  };
  const one = { ["TMPDIR"]: "/shell/one" };
  const two = { ["TMPDIR"]: "/shell/two" };
  const started = profileDirectories(
    profile,
    isolatedEnvironment(isolation, one),
  ).runtime;
  assert.ok(started.startsWith("/user/runtime/"), started);
  assert.deepEqual(
    [two, { ["XDG_RUNTIME_DIR"]: "/shell/xdg" }, {}].map(
      (shell) => developmentDirectories(profile, shell).runtime,
    ),
    [started, started, started],
    "a command in another shell finds that Node",
  );
  // The lint rule rejects a function that returns undefined outright.
  userAnchor.mock.mockImplementationOnce(() => [""].at(1));
  assert.deepEqual(developmentRuntime(one), one, "an OS that names none");
  assert.match(
    String(osAnchor()),
    process.platform === "darwin" ? /^\/./u : /^(undefined|\/run\/user\/\d+)$/u,
  );
});

void test("takes a dev Node for running when it holds its lock in the folder this shell names", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-isolation-"));
  try {
    const shell = { ["TMPDIR"]: join(sandbox, "shell") };
    const stray = profileDirectories(profile, shell).runtime;
    const looked = join(sandbox, "looked-up");
    assert.equal(developmentNodeState(profile, looked, shell).state, "stopped");
    mkdirSync(stray, { recursive: true });
    writeFileSync(join(stray, "instance.lock"), "");
    assert.equal(developmentNodeState(profile, looked, shell).state, "unknown");
    writeFileSync(
      join(stray, "connection.json"),
      JSON.stringify({ pid: process.pid }),
    );
    assert.deepEqual(developmentNodeState(profile, looked, shell), {
      pid: process.pid,
      state: "running",
    });
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("names a fresh dev profile per worktree and rejects unsafe names", () => {
  assert.equal(
    createProfileName("alpha", () => "0a1b2c"),
    "dev-alpha-0a1b2c",
  );
  assert.match(createProfileName("alpha"), developmentProfilePattern);
  assert.notEqual(createProfileName("alpha"), createProfileName("alpha"));
  ["", "Alpha", "-a", "a/b", "a".repeat(41), "default"].forEach((name) => {
    if (name === "default") {
      assert.doesNotMatch(name, developmentProfilePattern);
      return;
    }
    assert.throws(() => assertWorktreeName(name), /Invalid worktree name/u);
  });
});

/**
 * A directory laid out like a linked worktree: a `.git` file naming a
 * relative administrative directory, which holds Git's `commondir`.
 */
const createLinkedWorktree = () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-isolation-"));
  const root = join(sandbox, "worktree");
  mkdirSync(join(sandbox, "admin"), { recursive: true });
  mkdirSync(root);
  writeFileSync(join(sandbox, "admin", "commondir"), ".\n");
  writeFileSync(join(root, ".git"), "gitdir: ../admin\n");
  return { root, sandbox };
};

void test("keeps the isolation beside the worktree's Git metadata", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    assert.equal(readIsolation(root), undefined);
    const written = writeIsolation(root, { name: "alpha", profile });
    assert.equal(
      isolationPath(root),
      join(sandbox, "admin", "maia-dev-isolation.json"),
    );
    assert.equal(written.maiaHome, isolatedMaiaHome(root));
    rmSync(join(root, ".cache"), { force: true, recursive: true });
    assert.deepEqual(readIsolation(root), written, "survives a cleaned .cache");
    assert.equal(
      statSync(ensureMaiaHome(written).maiaHome).mode & 0o777,
      0o700,
    );
    const base = { ["PATH"]: "/bin" };
    assert.deepEqual(isolatedEnvironment(written, base), {
      ...base,
      ...runtime,
      ["MAIA_HOME"]: isolatedMaiaHome(root),
    });
    assert.deepEqual(isolatedEnvironment(undefined, base), base);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("reads a record written through a link to the worktree", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    const link = join(sandbox, "link");
    symlinkSync(root, link, "dir");
    writeIsolation(link, { name: "alpha", profile });
    assert.equal(readIsolation(root)?.maiaHome, isolatedMaiaHome(root));
    const path = String(isolationPath(root));
    const record = /** @type {Record<string, unknown>} */ (
      JSON.parse(readFileSync(path, "utf8"))
    );
    writeFileSync(
      path,
      JSON.stringify({ ...record, maiaHome: isolatedMaiaHome(sandbox) }),
    );
    assert.throws(() => readIsolation(root), /is invalid/u);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

/** @param {{ maiaHome: string; profile: string }} isolation */
const ownConfig = ({ maiaHome, profile: name }) =>
  join(maiaHome, "profiles", name, "config.toml");

void test("writes the block's Session range into the dev profile's own config.toml, over a range the file held", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    const written = writeIsolation(root, { name: "alpha", profile });
    const config = ownConfig(written);
    const range = portBlock(written.portSlot).nodeLeaseRange;
    assert.equal(
      readFileSync(config, "utf8"),
      `[node]\nport_range = "${range}"\n`,
    );
    writeFileSync(
      config,
      '[node]\nport_range = "41000-41999"\nmax_active_sessions = 3\n',
    );
    ensureMaiaHome(written);
    assert.equal(
      readFileSync(config, "utf8"),
      `[node]\nport_range = "${range}"\nmax_active_sessions = 3\n`,
    );
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("adopts an older worktree's home settings into its profile's file, leaving the home's file as it was", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    const written = writeIsolation(root, { name: "alpha", profile });
    const shared = join(written.maiaHome, "config.toml");
    const older =
      '[node]\nport_range = "41000-41999"\nmax_active_sessions = 3\n';
    // An older worktree: its settings sit in the home's file, none in its own.
    rmSync(join(written.maiaHome, "profiles"), {
      force: true,
      recursive: true,
    });
    writeFileSync(shared, older);
    ensureMaiaHome(written);
    const range = portBlock(written.portSlot).nodeLeaseRange;
    assert.equal(
      readFileSync(ownConfig(written), "utf8"),
      `[node]\nport_range = "${range}"\nmax_active_sessions = 3\n`,
    );
    assert.equal(readFileSync(shared, "utf8"), older);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("two worktrees keep their own port blocks in their own files", () => {
  const one = createLinkedWorktree();
  const two = createLinkedWorktree();
  try {
    const first = writeIsolation(one.root, {
      name: "alpha",
      portSlot: 1,
      profile,
    });
    const second = writeIsolation(two.root, {
      name: "beta",
      portSlot: 2,
      profile: "dev-beta-0a1b2c",
    });
    ensureMaiaHome(first);
    const ranges = [first, second].map((isolation) =>
      readFileSync(ownConfig(isolation), "utf8"),
    );
    assert.deepEqual(ranges, [
      `[node]\nport_range = "${portBlock(1).nodeLeaseRange}"\n`,
      `[node]\nport_range = "${portBlock(2).nodeLeaseRange}"\n`,
    ]);
    assert.notEqual(portBlock(1).nodeLeaseRange, portBlock(2).nodeLeaseRange);
  } finally {
    rmSync(one.sandbox, { force: true, recursive: true });
    rmSync(two.sandbox, { force: true, recursive: true });
  }
});

void test("records a port slot, and gives older records their hashed one", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    const hashed = hashedPortSlot(root);
    assert.equal(checkoutPorts(root).slot, hashed, "no record yet");
    const recorded = (hashed + 1) % portSlotCount;
    const written = writeIsolation(root, {
      name: "alpha",
      portSlot: recorded,
      profile,
    });
    assert.equal(written.portSlot, recorded);
    assert.equal(checkoutPorts(root).slot, recorded);
    const path = String(isolationPath(root));
    const { portSlot: _dropped, ...older } = written;
    writeFileSync(path, JSON.stringify(older));
    assert.equal(readIsolation(root)?.portSlot, hashed);
    [portSlotCount, -1, "3"].forEach((portSlot) => {
      writeFileSync(path, JSON.stringify({ ...written, portSlot }));
      assert.throws(() => readIsolation(root), /is invalid/u);
    });
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("rejects a foreign MAIA_HOME, the default profile and main checkouts", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    const written = writeIsolation(root, { name: "alpha", profile });
    const path = String(isolationPath(root));
    writeFileSync(
      path,
      JSON.stringify({ ...written, maiaHome: join(tmpdir(), "x") }),
    );
    assert.throws(() => readIsolation(root), /is invalid/u);
    writeFileSync(path, JSON.stringify({ ...written, profile: "default" }));
    assert.throws(() => readIsolation(root), /is invalid/u);
    const main = join(sandbox, "main");
    mkdirSync(join(main, ".git"), { recursive: true });
    assert.equal(isolationPath(main), undefined);
    assert.equal(readIsolation(main), undefined);
    assert.throws(
      () => writeIsolation(main, { name: "alpha", profile }),
      /not a linked Git worktree/u,
    );
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("gives the CLI the dev profile as MAIA_PROFILE over any inherited one", () => {
  const isolation = {
    maiaHome: "/tmp/maia-home",
    name: "alpha",
    portSlot: 3,
    profile,
    schemaVersion: /** @type {const} */ (1),
  };
  const base = { ["PATH"]: "/bin" };
  assert.deepEqual(isolatedCliEnvironment(isolation, base), {
    ...base,
    ...runtime,
    ["MAIA_HOME"]: "/tmp/maia-home",
    ["MAIA_PROFILE"]: profile,
  });
  assert.deepEqual(
    ["mine", "", "default"].map(
      (inherited) =>
        isolatedCliEnvironment(isolation, {
          ...base,
          ["MAIA_PROFILE"]: inherited,
        }).MAIA_PROFILE,
    ),
    [profile, profile, profile],
  );
  assert.deepEqual(isolatedCliEnvironment(undefined, base), base);
});

void test("gives a worktree another tool made its own profile on first use, and a main checkout none", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    const main = join(sandbox, "main");
    const inherited = { ["MAIA_PROFILE"]: "default" };
    mkdirSync(join(main, ".git"), { recursive: true });
    assert.equal(ensureIsolation(main), undefined);
    const isolation = ensureIsolation(root);
    assert.equal(isolation?.adopted, true);
    assert.match(isolation.profile, /^dev-worktree-[0-9a-f]{6}$/u);
    assert.deepEqual(isolatedCliEnvironment(isolation, inherited), {
      ...runtime,
      ["MAIA_HOME"]: join(root, ".cache", "dev", "maia-home"),
      ["MAIA_PROFILE"]: isolation.profile,
    });
    rmSync(join(root, ".cache"), { recursive: true });
    assert.deepEqual(ensureIsolation(root), isolation, "a later command");
    assert.equal(statSync(isolation.maiaHome).mode & 0o777, 0o700);
    assert.deepEqual(readIsolation(root), isolation);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("marks an adopted record so tooling older than adoption rejects it, and takes a Git folder elsewhere for a main checkout", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    const record = join(sandbox, "admin", "maia-dev-isolation.json");
    const adopted = ensureIsolation(root);
    assert.equal(adopted?.schemaVersion, 2);
    writeFileSync(record, JSON.stringify({ ...adopted, schemaVersion: 1 }));
    assert.throws(() => readIsolation(root), /is invalid.*delete .*admin/su);
    const made = writeIsolation(root, { name: "alpha", profile });
    assert.equal(made.schemaVersion, 1);
    writeFileSync(record, JSON.stringify({ ...made, schemaVersion: 2 }));
    assert.throws(() => readIsolation(root), /is invalid/u);
    rmSync(record);
    rmSync(join(sandbox, "admin", "commondir"));
    assert.equal(ensureIsolation(root), undefined, "--separate-git-dir");
    assert.equal(statSync(record, { throwIfNoEntry: false }), undefined);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

/**
 * A process that loads the module, says so, spins until the `start` directory
 * exists, and prints the profile of the isolation it gets for `root`.
 * @param {string} root @param {string} start
 */
const startFirstCommand = (root, start) => {
  const module = pathToFileURL(
    join(repositoryRoot, "scripts/dev/isolation.mjs"),
  ).href;
  const script = `import { existsSync } from "node:fs";
    const { ensureIsolation } = await import(${JSON.stringify(module)});
    console.log("loaded");
    while (!existsSync(${JSON.stringify(start)})) {}
    console.log(ensureIsolation(process.argv[1]).profile);`;
  const child = spawn(
    process.execPath,
    ["--input-type=module", "--eval", script, root],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  /** @type {Array<string>} */
  const output = [];
  child.stdout.on("data", (chunk) => output.push(String(chunk)));
  return { child, output };
};

void test("gives first commands that run at once in one worktree one profile", async () => {
  const { root, sandbox } = createLinkedWorktree();
  const start = join(sandbox, "start");
  try {
    const children = Array.from({ length: 5 }, () =>
      startFirstCommand(root, start),
    );
    await Promise.all(children.map(({ child }) => once(child.stdout, "data")));
    mkdirSync(start);
    await Promise.all(children.map(({ child }) => once(child, "close")));
    const profiles = children.map(({ output }) =>
      output.join("").trim().split("\n").at(-1),
    );
    assert.match(String(profiles[0]), developmentProfilePattern);
    assert.equal(new Set(profiles).size, 1, profiles.join(","));
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("names the registered profiles that no worktree's record names any more", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    const profile = String(ensureIsolation(root)?.profile);
    const registry = join(sandbox, "admin", "maia-dev-profiles");
    assert.deepEqual(orphanProfiles(root), []);
    writeFileSync(join(registry, "dev-outside-0a1b2c"), "../elsewhere\n");
    writeFileSync(join(registry, "not-a-profile"), "\n");
    mkdirSync(join(registry, "dev-unreadable-0a1b2c"));
    rmSync(join(sandbox, "admin", "maia-dev-isolation.json"));
    assert.deepEqual(orphanProfiles(root), [profile]);
    forgetProfile(root, profile);
    assert.deepEqual(orphanProfiles(root), []);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

/**
 * The protocol's own location resolver, loaded from its TypeScript source
 * (Node strips the types).
 * @returns {Promise<(input: { profile: string }) => unknown>}
 */
const protocolLocationResolver = async () => {
  const module = /** @type {unknown} */ (
    await import(
      pathToFileURL(
        join(
          repositoryRoot,
          "packages/protocol/src/local-node/profile-location/profile-location.ts",
        ),
      ).href
    )
  );
  const resolver =
    typeof module === "object" && module !== null
      ? /** @type {unknown} */ (
          Reflect.get(module, "resolveCurrentLocalNodeProfileLocation")
        )
      : undefined;
  assert.ok(typeof resolver === "function");
  return (input) =>
    /** @type {unknown} */ (Reflect.apply(resolver, undefined, [input]));
};

void test("derives the profile hash and runtime directory like the protocol", async () => {
  const resolveLocation = await protocolLocationResolver();
  const expected = resolveLocation({ profile });
  assert.ok(typeof expected === "object" && expected !== null);
  const directories = profileDirectories(profile, process.env);
  assert.equal(directories.hash, Reflect.get(expected, "profileHash"));
  assert.equal(directories.runtime, Reflect.get(expected, "runtimeDirectory"));
});

void test("keeps a profile's state under the HOME it is given and its runtime under TMPDIR", () => {
  const environment = { ["TMPDIR"]: tmpdir() };
  const own = profileDirectories(profile, environment, "/lab/home");
  const usual = profileDirectories(profile, environment);
  assert.ok(own.state.startsWith("/lab/home/"));
  assert.ok(own.observability.startsWith("/lab/home/"));
  assert.equal(own.hash, usual.hash);
  assert.equal(own.runtime, usual.runtime);
  assert.notEqual(own.state, usual.state);
  assert.equal(basename(own.state), own.hash);
});

void test("keeps a profile's runtime under the TMPDIR it is given, and ignores a relative one", () => {
  const given = profileDirectories(profile, { ["TMPDIR"]: "/lab/tmp" });
  assert.ok(given.runtime.startsWith("/lab/tmp/maia-"));
  const relative = profileDirectories(profile, { ["TMPDIR"]: "relative/tmp" });
  assert.equal(relative.runtime, profileDirectories(profile, {}).runtime);
});

void test("derives the state directories like the Node", () => {
  const stateRoot = readFileSync(
    join(
      repositoryRoot,
      "packages/protocol/src/local-node/profile-location/profile-location.ts",
    ),
    "utf8",
  );
  assert.match(
    stateRoot,
    /join\(\s*homedir\(\),\s*"Library",\s*"Application Support",\s*"Maia",\s*"state",?\s*\)/u,
  );
  assert.match(stateRoot, /join\(stateRoot, "maia", "state"\)/u);
  const nodePaths = readFileSync(
    join(
      repositoryRoot,
      "services/node/src/runtime/instance-lock/profile-paths.ts",
    ),
    "utf8",
  );
  assert.match(
    nodePaths,
    /currentLocalNodeStateRoot\(process\.env\.XDG_STATE_HOME\)/u,
  );
  assert.match(nodePaths, /join\(persistent\.state, location\.profileHash\)/u);
});

void test("reads whether the profile's Node runs from its runtime directory", () => {
  const runtime = mkdtempSync(join(tmpdir(), "maia-node-state-"));
  try {
    assert.deepEqual(nodeState(join(runtime, "missing")), { state: "stopped" });
    const descriptor = join(runtime, "connection.json");
    writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
    assert.deepEqual(nodeState(runtime), {
      pid: process.pid,
      state: "running",
    });
    const exited = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(descriptor, JSON.stringify({ pid: exited }));
    assert.deepEqual(nodeState(runtime), { state: "stopped" });
    mkdirSync(join(runtime, "instance.lock"));
    assert.deepEqual(nodeState(runtime), { state: "unknown" });
    writeFileSync(descriptor, "not json");
    assert.deepEqual(nodeState(runtime), { state: "unknown" });
  } finally {
    rmSync(runtime, { force: true, recursive: true });
  }
});

const OWNED_HASH = "0123456789abcdef";
const LEVELS = ["maia", "state", OWNED_HASH];

void test("takes a profile folder below its anchor, behind a linked anchor too, and no other", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "maia-owned-")));
  try {
    const anchor = join(base, "anchor");
    const leaf = join(anchor, ...LEVELS);
    mkdirSync(leaf, { recursive: true });
    assert.equal(isOwnedProfileDirectory(anchor, leaf, OWNED_HASH), true);
    assert.equal(isOwnedProfileDirectory(anchor, leaf, "other"), false);
    assert.equal(isOwnedProfileDirectory(anchor, anchor, "anchor"), false);
    assert.equal(
      isOwnedProfileDirectory(anchor, join(base, OWNED_HASH), OWNED_HASH),
      false,
    );
    const linked = join(base, "linked-anchor");
    symlinkSync(anchor, linked);
    assert.equal(
      isOwnedProfileDirectory(linked, join(linked, ...LEVELS), OWNED_HASH),
      true,
    );
  } finally {
    rmSync(base, { force: true, recursive: true });
  }
});

void test("refuses a profile folder when any level below its anchor, the leaf included, is a link", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "maia-owned-")));
  try {
    LEVELS.forEach((name, index) => {
      const outside = join(base, `outside-${name}`);
      mkdirSync(join(outside, ...LEVELS.slice(index + 1)), { recursive: true });
      const holder = join(base, `holder-${name}`);
      mkdirSync(join(holder, ...LEVELS.slice(0, index)), { recursive: true });
      symlinkSync(outside, join(holder, ...LEVELS.slice(0, index + 1)));
      assert.equal(
        isOwnedProfileDirectory(holder, join(holder, ...LEVELS), OWNED_HASH),
        false,
        name,
      );
    });
  } finally {
    rmSync(base, { force: true, recursive: true });
  }
});

void test("cleans a profile folder in the /tmp fallback though /tmp is not the user's", () => {
  const hash = "fedcba9876543210";
  const root = mkdtempSync(join(tmpdir(), "maia-fallback-"));
  try {
    const path = join(root, hash);
    mkdirSync(path);
    assert.equal(isOwnedProfileDirectory(tmpdir(), path, hash), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
