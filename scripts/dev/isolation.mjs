import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import process from "node:process";

import { writeNodePortRange } from "./run/node-config.mjs";
import {
  checkoutPortSlot,
  gitDirectories,
  hashedPortSlot,
  isolationRecord,
  isPortSlot,
  portBlock,
  withLock,
} from "./worktree/ports.mjs";

/**
 * A linked worktree's Maia isolation: its own Node profile and its own
 * MAIA_HOME inside the worktree, so its dev Node, CLI and tests never use the
 * user's ~/.maia or default-profile Node, and its own port block (ports.mjs).
 * `pnpm dev:worktree create` writes it. In a worktree another tool made, the
 * first `pnpm maia`, `pnpm dev:node`, `pnpm dev:desktop` or
 * `pnpm dev:worktree adopt` writes it (`ensureIsolation`), marked `adopted`:
 * that tool owns the checkout, so this tooling never removes it. An adopted
 * record carries schema version 2, which tooling older than adoption rejects
 * instead of taking the checkout for its own. A main checkout has no record
 * and keeps the normal behavior.
 */

/** @typedef {Readonly<{ adopted?: true; maiaHome: string; name: string; portSlot: number; profile: string; schemaVersion: 1 | 2 }>} Isolation */
/**
 * `anchors` are the folders the user or system configured, which hold the
 * profile's folders below them: the state home (XDG_STATE_HOME, or HOME on
 * macOS) and the runtime anchor (XDG_RUNTIME_DIR, or TMPDIR).
 * @typedef {Readonly<{ anchors: Readonly<{ runtime: string; state: string }>; hash: string; observability: string; runtime: string; state: string }>} ProfileDirectories
 */

const worktreeNamePattern = /^[a-z0-9][a-z0-9-]{0,39}$/u;
export const developmentProfilePattern =
  /^dev-[a-z0-9][a-z0-9-]*-[0-9a-f]{6}$/u;

/**
 * The record lives beside Git's own per-worktree metadata, in the Git folder
 * a linked worktree's `.git` file names: `git clean -fdx` or removing
 * `.cache/` keeps it, and `git worktree remove` deletes it with the worktree.
 * A main checkout or a directory outside Git has none.
 * @param {string} root
 */
export const isolationPath = (root) => {
  const directories = gitDirectories(root);
  return directories?.linked === true
    ? join(directories.own, isolationRecord)
    : undefined;
};

const maiaHomeBelow = join(".cache", "dev", "maia-home");

/** @param {string} root */
export const isolatedMaiaHome = (root) => join(root, maiaHomeBelow);

/**
 * Whether a record's MAIA_HOME is this checkout's, also when `create` wrote it
 * through a link to the checkout (macOS `/tmp`).
 * @param {unknown} maiaHome @param {string} root
 */
const isOwnMaiaHome = (maiaHome, root) => {
  if (maiaHome === isolatedMaiaHome(root)) return true;
  if (typeof maiaHome !== "string" || !maiaHome.endsWith(sep + maiaHomeBelow)) {
    return false;
  }
  try {
    return (
      realpathSync(maiaHome.slice(0, -maiaHomeBelow.length)) ===
      realpathSync(root)
    );
  } catch {
    return false;
  }
};

/** @param {string} name */
export const assertWorktreeName = (name) => {
  if (!worktreeNamePattern.test(name)) {
    throw new Error(
      `Invalid worktree name "${name}": use 1-40 lowercase letters, digits or hyphens, starting with a letter or digit.`,
    );
  }
  return name;
};

/**
 * A fresh profile per worktree, so a recreated worktree never reuses older
 * state.
 * @param {string} name @param {() => string} [suffix]
 */
export const createProfileName = (
  name,
  suffix = () => randomBytes(3).toString("hex"),
) => `dev-${assertWorktreeName(name)}-${suffix()}`;

/**
 * A record written before port blocks has no slot and keeps the one hashed
 * from its path.
 * @param {unknown} value @param {string} root @returns {Isolation}
 */
const validateIsolation = (value, root) => {
  const record =
    typeof value === "object" && value !== null
      ? /** @type {Record<string, unknown>} */ (value)
      : {};
  const { adopted, maiaHome, name, profile, schemaVersion } = record;
  const portSlot = record.portSlot ?? hashedPortSlot(root);
  if (
    (schemaVersion !== 1 && schemaVersion !== 2) ||
    (schemaVersion === 2) !== (adopted === true) ||
    !isPortSlot(portSlot) ||
    typeof name !== "string" ||
    !worktreeNamePattern.test(name) ||
    typeof profile !== "string" ||
    !developmentProfilePattern.test(profile) ||
    !isOwnMaiaHome(maiaHome, root)
  ) {
    throw new Error(
      `The dev isolation of ${root} is invalid; recreate the worktree with pnpm dev:worktree, or, in a worktree another tool made, delete ${String(isolationPath(root))} and run the command again.`,
    );
  }
  return {
    ...(adopted === true ? { adopted } : {}),
    maiaHome: isolatedMaiaHome(root),
    name,
    portSlot,
    profile,
    schemaVersion,
  };
};

/**
 * Creates the private MAIA_HOME, also after someone cleans `.cache/`, gives
 * the worktree's profile its own `config.toml` (a copy of the home's when
 * it had none, so an older worktree keeps its settings) and sets
 * `port_range` there to the Session range of the worktree's block, so two
 * dev Nodes never lease the same port. The block always wins over a range
 * the file held; its other settings stay.
 * @param {Isolation} isolation
 */
export const ensureMaiaHome = (isolation) => {
  mkdirSync(isolation.maiaHome, { mode: 0o700, recursive: true });
  chmodSync(isolation.maiaHome, 0o700);
  writeNodePortRange(isolation, portBlock(isolation.portSlot).nodeLeaseRange);
  return isolation;
};

/** @param {string} root @returns {Isolation | undefined} */
export const readIsolation = (root) => {
  const path = isolationPath(root);
  if (path === undefined || !existsSync(path)) return;
  return validateIsolation(
    /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8"))),
    root,
  );
};

/**
 * The port block of any checkout: a dev worktree's recorded slot, otherwise
 * the slot its first dev command records (`checkoutPortSlot`).
 * @param {string} root
 */
export const checkoutPorts = (root) => portBlock(checkoutPortSlot(root));

const profileRegistry = "maia-dev-profiles";

/**
 * Writes the record, and registers the profile in the clone's shared Git
 * folder with the place of the worktree's own one (`orphanProfiles`).
 * @param {string} root @param {Readonly<{ adopted?: true; name: string; portSlot?: number; profile: string }>} identity
 */
export const writeIsolation = (root, identity) => {
  const directories = gitDirectories(root);
  if (directories?.linked !== true) {
    throw new Error(`${root} is not a linked Git worktree.`);
  }
  const { own, shared } = directories;
  const schemaVersion = identity.adopted === true ? 2 : 1;
  const isolation = ensureMaiaHome(
    validateIsolation(
      { ...identity, maiaHome: isolatedMaiaHome(root), schemaVersion },
      root,
    ),
  );
  const path = join(own, isolationRecord);
  const draft = `${path}.${String(process.pid)}`;
  const record = `${JSON.stringify(isolation, undefined, 2)}\n`;
  writeFileSync(draft, record, { mode: 0o600 });
  renameSync(draft, path);
  mkdirSync(join(shared, profileRegistry), { recursive: true });
  writeFileSync(
    join(shared, profileRegistry, isolation.profile),
    `${relative(shared, own)}\n`,
  );
  return isolation;
};

/** A worktree name from the directory another tool gave it. @param {string} root */
const adoptedName = (root) =>
  basename(realpathSync(root))
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+/u, "")
    .slice(0, 40) || "worktree";

/**
 * The isolation of a linked worktree, with its MAIA_HOME in place. In a
 * worktree another tool made (`git worktree add`, an editor, an agent
 * harness) the first command that needs it writes it, under a lock so two
 * first commands agree on one profile. No Maia command in a linked worktree
 * then reaches the user's default Node or ~/.maia. A main checkout or a
 * directory outside Git has none.
 * @param {string} root @returns {Isolation | undefined}
 */
export const ensureIsolation = (root) => {
  const directories = gitDirectories(root);
  if (directories?.linked !== true) return;
  const existing = readIsolation(root);
  if (existing !== undefined) return ensureMaiaHome(existing);
  const name = adoptedName(root);
  const portSlot = checkoutPortSlot(root);
  return withLock(
    join(directories.own, "maia-dev-isolation.lock"),
    () =>
      readIsolation(root) ??
      writeIsolation(root, {
        adopted: true,
        name,
        portSlot,
        profile: createProfileName(name),
      }),
  );
};

/** @param {string} root @param {string} profile */
export const forgetProfile = (root, profile) => {
  const shared = gitDirectories(root)?.shared;
  if (shared === undefined) return;
  rmSync(join(shared, profileRegistry, profile), { force: true });
};

/**
 * The dev profiles this clone registered that no worktree names any more: Git
 * deleted the worktree's own folder with it, or the folder's record names
 * another profile. Their Node data lies outside the worktree, so nothing else
 * removes it. An entry that names no place inside the shared folder, or that
 * this cannot read, stays.
 * @param {string} root @returns {ReadonlyArray<string>}
 */
export const orphanProfiles = (root) => {
  const shared = gitDirectories(root)?.shared;
  const registry = join(shared ?? "", profileRegistry);
  if (shared === undefined || !existsSync(registry)) return [];
  return readdirSync(registry).filter((profile) => {
    if (!developmentProfilePattern.test(profile)) return false;
    try {
      const place = readFileSync(join(registry, profile), "utf8").trim();
      if (isAbsolute(place) || place.startsWith("..")) return false;
      const record = join(shared, place, isolationRecord);
      return !(
        existsSync(record) &&
        readFileSync(record, "utf8").includes(`"${profile}"`)
      );
    } catch {
      return false;
    }
  });
};

/**
 * A dev worktree's MAIA_HOME, whose profile's `config.toml` holds the
 * Session port range of its block (`ensureMaiaHome`).
 * @param {Isolation | undefined} isolation
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {NodeJS.ProcessEnv}
 */
export const isolatedEnvironment = (isolation, environment) =>
  isolation === undefined
    ? { ...environment }
    : {
        ...developmentRuntime(environment),
        ["MAIA_HOME"]: isolation.maiaHome,
      };

/**
 * The CLI's environment in a dev worktree: its MAIA_HOME, and the dev Node
 * profile as MAIA_PROFILE, which the CLI applies to the commands that reach a
 * Node. An inherited MAIA_PROFILE never wins, so an empty or foreign value
 * cannot reach the default Node; a `--profile` flag still does.
 * @param {Isolation | undefined} isolation
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {NodeJS.ProcessEnv}
 */
export const isolatedCliEnvironment = (isolation, environment) =>
  isolation === undefined
    ? { ...environment }
    : {
        ...isolatedEnvironment(isolation, environment),
        ["MAIA_PROFILE"]: isolation.profile,
      };

const effectiveUserIdentity = () =>
  typeof process.getuid === "function"
    ? String(process.getuid())
    : userInfo().username;

/**
 * The folder the OS gives this user for runtime files, whatever the shell
 * names: the one systemd-logind makes on Linux, the per-user temporary folder
 * on macOS; undefined where the OS has none. Tests stand in their own.
 */
export const userRuntime = {
  /** @returns {string | undefined} */
  anchor: () => {
    if (osAnchor.length === 0) osAnchor.push(readOsAnchor());
    return osAnchor[0];
  },
};

/** The OS's answer, asked once. @type {Array<string | undefined>} */
const osAnchor = [];

const readOsAnchor = () => {
  if (process.platform === "linux") {
    const folder = `/run/user/${effectiveUserIdentity()}`;
    return isOwnRealDirectory(folder) ? folder : undefined;
  }
  const answer = spawnSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], {
    encoding: "utf8",
  });
  const folder = answer.status === 0 ? answer.stdout.trim() : "";
  return isAbsolute(folder) ? folder : undefined;
};

/**
 * A Node keeps its instance lock under the runtime folder its environment
 * names (XDG_RUNTIME_DIR on Linux, else TMPDIR), so two shells that differ in
 * it would run two Nodes of one profile on one database, and a command in one
 * would take the other's Node for stopped. Dev tooling starts and looks up a
 * dev profile's Node under the user's own folder instead.
 * @param {Readonly<NodeJS.ProcessEnv>} [environment]
 * @returns {NodeJS.ProcessEnv}
 */
export const developmentRuntime = (environment = process.env) => {
  const anchor = userRuntime.anchor();
  const variable = process.platform === "linux" ? "XDG_RUNTIME_DIR" : "TMPDIR";
  return anchor === undefined
    ? { ...environment }
    : { ...environment, [variable]: anchor };
};

/**
 * The folder that holds the Node's runtime root: XDG_RUNTIME_DIR on Linux,
 * else the TMPDIR of its environment, which the lab records at startup, or of
 * this process.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const runtimeAnchor = (environment) => {
  const runtimeDirectory = environment.XDG_RUNTIME_DIR;
  const temporary = environment.TMPDIR;
  if (
    process.platform === "linux" &&
    runtimeDirectory !== undefined &&
    isAbsolute(runtimeDirectory)
  ) {
    return runtimeDirectory;
  }
  return temporary !== undefined && isAbsolute(temporary)
    ? temporary
    : tmpdir();
};

/** @param {Readonly<NodeJS.ProcessEnv>} environment */
const runtimeRoot = (environment) => {
  const runtimeDirectory = environment.XDG_RUNTIME_DIR;
  return join(
    runtimeAnchor(environment),
    process.platform === "linux" &&
      runtimeDirectory !== undefined &&
      isAbsolute(runtimeDirectory)
      ? "maia"
      : `maia-${effectiveUserIdentity()}`,
  );
};

/** The folder that holds the state root: the state home, or HOME on macOS. @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} home */
const stateAnchor = (environment, home) => {
  const stateHome = environment.XDG_STATE_HOME;
  if (process.platform === "darwin") return home;
  return stateHome !== undefined && isAbsolute(stateHome)
    ? stateHome
    : join(home, ".local", "state");
};

/** @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} home */
const stateRoot = (environment, home) =>
  process.platform === "darwin"
    ? join(home, "Library", "Application Support", "Maia")
    : join(stateAnchor(environment, home), "maia");

/**
 * Mirrors resolveLocalNodeProfileLocation in packages/protocol and
 * defaultStateRoot in services/node/src/runtime/instance-lock/profile-paths.ts for macOS
 * and Linux; isolation.test.mjs checks the shared parts against them. A Node
 * started with another HOME (the dogfood lab) keeps its state under that home.
 * @param {string} profile
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @param {string} [home]
 * @returns {ProfileDirectories}
 */
export const profileDirectories = (profile, environment, home = homedir()) => {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error("Dev worktree isolation supports macOS and Linux.");
  }
  const hash = createHash("sha256")
    .update(`${effectiveUserIdentity()}:${profile}`)
    .digest("hex")
    .slice(0, 16);
  const state = stateRoot(environment, home);
  return {
    anchors: {
      runtime: runtimeAnchor(environment),
      state: stateAnchor(environment, home),
    },
    hash,
    observability: join(state, "observability", hash),
    runtime: join(runtimeRoot(environment), hash),
    state: join(state, "state", hash),
  };
};

/** @param {number} pid */
export const processIsAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
};

/** @param {string} descriptor @returns {number | undefined} */
const descriptorPid = (descriptor) => {
  try {
    const parsed = /** @type {unknown} */ (
      JSON.parse(readFileSync(descriptor, "utf8"))
    );
    const pid =
      typeof parsed === "object" && parsed !== null
        ? /** @type {unknown} */ (Reflect.get(parsed, "pid"))
        : undefined;
    return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0
      ? pid
      : undefined;
  } catch {
    return;
  }
};

/**
 * Where the Node keeps its coding Claude Code Sessions' temporary folders:
 * `<runtime root>/ct/<profile hash>`, beside the profile's runtime directory
 * (services/node runtime/session-temporary).
 * @param {Readonly<{ hash: string; runtime: string }>} directories
 */
export const profileTemporaryDirectory = ({ hash, runtime }) =>
  join(dirname(runtime), "ct", hash);

/**
 * Whether the profile's Node runs: a ready Node publishes connection.json with
 * its pid and removes it when it stops. A remaining instance lock without a
 * live descriptor means the Node is starting or crashed, so the state is
 * unknown.
 * @param {string} runtimeDirectory
 * @returns {Readonly<{ state: "running"; pid: number } | { state: "stopped" | "unknown" }>}
 */
export const nodeState = (runtimeDirectory) => {
  const descriptor = join(runtimeDirectory, "connection.json");
  const metadata = lstatSync(descriptor, { throwIfNoEntry: false });
  const pid =
    metadata !== undefined && !metadata.isSymbolicLink()
      ? descriptorPid(descriptor)
      : undefined;
  if (pid !== undefined && processIsAlive(pid)) {
    return { pid, state: "running" };
  }
  return existsSync(join(runtimeDirectory, "instance.lock"))
    ? { state: "unknown" }
    : { state: "stopped" };
};

/**
 * The folders of a dev profile, its runtime under the user's own folder
 * (`developmentRuntime`).
 * @param {string} profile @param {Readonly<NodeJS.ProcessEnv>} [environment]
 */
export const developmentDirectories = (profile, environment = process.env) =>
  profileDirectories(profile, developmentRuntime(environment));

/**
 * Whether a dev profile's Node runs: in `runtime`, the folder dev tooling
 * looked up, else in the one this shell names, where a Node started by hand,
 * or before dev tooling named the folder, still holds its lock.
 * @param {string} profile @param {string} runtime
 * @param {Readonly<NodeJS.ProcessEnv>} [environment]
 */
export const developmentNodeState = (
  profile,
  runtime,
  environment = process.env,
) => {
  const state = nodeState(runtime);
  return state.state === "stopped"
    ? nodeState(profileDirectories(profile, environment).runtime)
    : state;
};

/** @param {string} path */
const isOwnRealDirectory = (path) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  return (
    metadata !== undefined &&
    metadata.isDirectory() &&
    !metadata.isSymbolicLink() &&
    (typeof process.getuid !== "function" || metadata.uid === process.getuid())
  );
};

/**
 * Whether a recursive removal may take a profile folder. It carries the
 * profile hash as its name and lies below its anchor, the folder the user or
 * system configured. The anchor may be, or sit under, a link: the check
 * ignores the anchor and everything above it. Each folder below it, the leaf
 * included, must be a folder of this user and not a link, so the path lies
 * where its name says and a link at any level refuses.
 * @param {string} anchor @param {string} path @param {string} hash
 */
export const isOwnedProfileDirectory = (anchor, path, hash) => {
  const below = relative(anchor, path);
  if (basename(path) !== hash || below === "" || below.startsWith("..")) {
    return false;
  }
  if (isAbsolute(below)) return false;
  let folder = anchor;
  return below.split(sep).every((name) => {
    folder = join(folder, name);
    return isOwnRealDirectory(folder);
  });
};

/** @param {string} path @param {string} directory */
export const isInside = (path, directory) => {
  const relation = relative(realpathSync(directory), realpathSync(path));
  return !relation.startsWith("..") && !isAbsolute(relation);
};
