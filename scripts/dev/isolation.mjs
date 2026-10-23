import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";

import { hashedPortSlot, isPortSlot, portBlock } from "./ports.mjs";

/**
 * A development worktree's Maia isolation: its own Node profile and its own
 * MAIA_HOME inside the worktree, so its dev Node, CLI and tests never use the
 * user's ~/.maia or default-profile Node, and its own port block (ports.mjs).
 * `pnpm dev:worktree create` writes it; `pnpm maia` and `pnpm dev:node` apply
 * it. Checkouts without a record, including every main checkout, keep the
 * normal behavior.
 */

/** @typedef {Readonly<{ maiaHome: string; name: string; portSlot: number; profile: string; schemaVersion: 1 }>} Isolation */
/** @typedef {Readonly<{ hash: string; observability: string; runtime: string; state: string }>} ProfileDirectories */

const worktreeNamePattern = /^[a-z0-9][a-z0-9-]{0,39}$/u;
export const developmentProfilePattern =
  /^dev-[a-z0-9][a-z0-9-]*-[0-9a-f]{6}$/u;

/**
 * The Git administrative directory of a linked worktree, named by the
 * worktree's `.git` file; undefined for a main checkout or a non-Git
 * directory.
 * @param {string} root
 */
const worktreeAdministrativeDirectory = (root) => {
  const marker = join(root, ".git");
  if (!existsSync(marker) || !lstatSync(marker).isFile()) return;
  const line = readFileSync(marker, "utf8")
    .split("\n")
    .find((entry) => entry.startsWith("gitdir: "));
  return line === undefined
    ? undefined
    : resolve(root, line.slice("gitdir: ".length).trim());
};

/**
 * The record lives beside Git's own per-worktree metadata: `git clean -fdx`
 * or removing `.cache/` keeps it, and `git worktree remove` deletes it with
 * the worktree.
 * @param {string} root
 */
export const isolationPath = (root) => {
  const directory = worktreeAdministrativeDirectory(root);
  return directory === undefined
    ? undefined
    : join(directory, "maia-dev-isolation.json");
};

/** @param {string} root */
export const isolatedMaiaHome = (root) =>
  join(root, ".cache", "dev", "maia-home");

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
  const { maiaHome, name, profile, schemaVersion } = record;
  const portSlot = record.portSlot ?? hashedPortSlot(root);
  if (
    schemaVersion !== 1 ||
    !isPortSlot(portSlot) ||
    typeof name !== "string" ||
    !worktreeNamePattern.test(name) ||
    typeof profile !== "string" ||
    !developmentProfilePattern.test(profile) ||
    maiaHome !== isolatedMaiaHome(root)
  ) {
    throw new Error(
      `The dev isolation of ${root} is invalid; recreate the worktree with pnpm dev:worktree.`,
    );
  }
  return { maiaHome, name, portSlot, profile, schemaVersion };
};

/**
 * Creates the private MAIA_HOME, also after someone cleans `.cache/`.
 * @param {Isolation} isolation
 */
export const ensureMaiaHome = (isolation) => {
  mkdirSync(isolation.maiaHome, { mode: 0o700, recursive: true });
  chmodSync(isolation.maiaHome, 0o700);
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
 * the slot hashed from its path.
 * @param {string} root
 */
export const checkoutPorts = (root) =>
  portBlock(readIsolation(root)?.portSlot ?? hashedPortSlot(root));

/** @param {string} root @param {Readonly<{ name: string; portSlot?: number; profile: string }>} identity */
export const writeIsolation = (root, { name, portSlot, profile }) => {
  const path = isolationPath(root);
  if (path === undefined) {
    throw new Error(`${root} is not a linked Git worktree.`);
  }
  const isolation = ensureMaiaHome(
    validateIsolation(
      {
        maiaHome: isolatedMaiaHome(root),
        name,
        portSlot,
        profile,
        schemaVersion: 1,
      },
      root,
    ),
  );
  writeFileSync(path, `${JSON.stringify(isolation, undefined, 2)}\n`, {
    mode: 0o600,
  });
  return isolation;
};

/**
 * A dev worktree's MAIA_HOME and the Session port range of its block. An
 * inherited MAIA_PORT_RANGE never wins, so two dev Nodes never lease the
 * same port.
 * @param {Isolation | undefined} isolation
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {NodeJS.ProcessEnv}
 */
export const isolatedEnvironment = (isolation, environment) =>
  isolation === undefined
    ? { ...environment }
    : {
        ...environment,
        ["MAIA_HOME"]: isolation.maiaHome,
        ["MAIA_PORT_RANGE"]: portBlock(isolation.portSlot).nodeLeaseRange,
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
 * The Node's runtime root: under the TMPDIR of its environment, which the lab
 * records at startup, or else of this process.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const runtimeRoot = (environment) => {
  const runtimeDirectory = environment.XDG_RUNTIME_DIR;
  const temporary = environment.TMPDIR;
  return process.platform === "linux" &&
    runtimeDirectory !== undefined &&
    isAbsolute(runtimeDirectory)
    ? join(runtimeDirectory, "maia")
    : join(
        temporary !== undefined && isAbsolute(temporary) ? temporary : tmpdir(),
        `maia-${effectiveUserIdentity()}`,
      );
};

/** @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} home */
const stateRoot = (environment, home) => {
  if (process.platform === "darwin") {
    return join(home, "Library", "Application Support", "Maia");
  }
  const stateHome = environment.XDG_STATE_HOME;
  return join(
    stateHome !== undefined && isAbsolute(stateHome)
      ? stateHome
      : join(home, ".local", "state"),
    "maia",
  );
};

/**
 * Mirrors resolveLocalNodeProfileLocation in packages/protocol and
 * defaultStateRoot in services/node/src/runtime/profile-paths.ts for macOS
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
 * A removable directory must be a real directory owned by this user and named
 * after the profile hash.
 * @param {string} path @param {string} hash
 */
export const isOwnedProfileDirectory = (path, hash) => {
  if (!existsSync(path) || basename(path) !== hash) return false;
  const metadata = lstatSync(path);
  return (
    metadata.isDirectory() &&
    !metadata.isSymbolicLink() &&
    (typeof process.getuid !== "function" || metadata.uid === process.getuid())
  );
};

/** @param {string} path @param {string} directory */
export const isInside = (path, directory) => {
  const relation = relative(realpathSync(directory), realpathSync(path));
  return !relation.startsWith("..") && !isAbsolute(relation);
};
