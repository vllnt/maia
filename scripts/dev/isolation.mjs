import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import process from "node:process";

/**
 * A development worktree's Maia isolation: its own Node profile and its own
 * MAIA_HOME inside the worktree, so its dev Node, CLI and tests never use the
 * user's ~/.maia or default-profile Node. `pnpm dev:worktree create` writes
 * it; `pnpm maia` and `pnpm dev:node` apply it. Checkouts without the file
 * keep the normal behavior.
 */

/** @typedef {Readonly<{ maiaHome: string; name: string; profile: string; schemaVersion: 1 }>} Isolation */
/** @typedef {Readonly<{ hash: string; observability: string; runtime: string; state: string }>} ProfileDirectories */

export const worktreeNamePattern = /^[a-z0-9][a-z0-9-]{0,39}$/u;
export const developmentProfilePattern =
  /^dev-[a-z0-9][a-z0-9-]*-[0-9a-f]{6}$/u;

/**
 * Commands the CLI resolves through a Node profile. Keep this list equal to
 * NODE_BACKED_COMMANDS in apps/cli/src/cli/cli.ts; isolation.test.mjs
 * compares them.
 */
export const nodeBackedCommands = Object.freeze([
  "connection",
  "container",
  "context",
  "execution",
  "integration",
  "interaction",
  "login",
  "mcp",
  "monitor",
  "presentation",
  "project",
  "provider",
  "receipt",
  "run",
  "session",
  "status",
  "terminal",
  "turn",
  "workspace",
]);

/** @param {string} root */
export const isolationPath = (root) =>
  join(root, ".cache", "dev", "isolation.json");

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

/** @param {unknown} value @param {string} root @returns {Isolation} */
const validateIsolation = (value, root) => {
  const record =
    typeof value === "object" && value !== null
      ? /** @type {Record<string, unknown>} */ (value)
      : {};
  const { maiaHome, name, profile, schemaVersion } = record;
  if (
    schemaVersion !== 1 ||
    typeof name !== "string" ||
    !worktreeNamePattern.test(name) ||
    typeof profile !== "string" ||
    !developmentProfilePattern.test(profile) ||
    maiaHome !== isolatedMaiaHome(root)
  ) {
    throw new Error(
      `${isolationPath(root)} is invalid; recreate the worktree with pnpm dev:worktree.`,
    );
  }
  return { maiaHome, name, profile, schemaVersion };
};

/** @param {string} root @returns {Isolation | undefined} */
export const readIsolation = (root) => {
  const path = isolationPath(root);
  if (!existsSync(path)) return;
  return validateIsolation(
    /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8"))),
    root,
  );
};

/** @param {string} root @param {Readonly<{ name: string; profile: string }>} identity */
export const writeIsolation = (root, { name, profile }) => {
  const isolation = validateIsolation(
    { maiaHome: isolatedMaiaHome(root), name, profile, schemaVersion: 1 },
    root,
  );
  mkdirSync(isolation.maiaHome, { mode: 0o700, recursive: true });
  chmodSync(isolation.maiaHome, 0o700);
  writeFileSync(
    isolationPath(root),
    `${JSON.stringify(isolation, undefined, 2)}\n`,
    { mode: 0o600 },
  );
  return isolation;
};

/**
 * Prepends `--profile` when the command resolves a Node and the caller did not
 * choose a profile. Leading `--json` and `--profile` are the CLI's global
 * options.
 * @param {ReadonlyArray<string>} arguments_ @param {string} profile
 */
export const withDevelopmentProfile = (arguments_, profile) => {
  const command = arguments_.find(
    (token, index) =>
      token !== "--json" &&
      token !== "--profile" &&
      arguments_[index - 1] !== "--profile",
  );
  const commandIndex =
    command === undefined ? arguments_.length : arguments_.indexOf(command);
  const chosen = arguments_.slice(0, commandIndex).includes("--profile");
  return command !== undefined &&
    nodeBackedCommands.includes(command) &&
    !chosen
    ? ["--profile", profile, ...arguments_]
    : [...arguments_];
};

/**
 * @param {Isolation | undefined} isolation
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {NodeJS.ProcessEnv}
 */
export const isolatedEnvironment = (isolation, environment) =>
  isolation === undefined
    ? { ...environment }
    : { ...environment, ["MAIA_HOME"]: isolation.maiaHome };

const effectiveUserIdentity = () =>
  typeof process.getuid === "function"
    ? String(process.getuid())
    : userInfo().username;

/**
 * Mirrors resolveLocalNodeProfileLocation in packages/protocol and
 * defaultStateRoot in services/node/src/runtime/profile-paths.ts for macOS
 * and Linux; isolation.test.mjs checks the shared parts against them.
 * @param {string} profile
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {ProfileDirectories}
 */
export const profileDirectories = (profile, environment) => {
  const hash = createHash("sha256")
    .update(`${effectiveUserIdentity()}:${profile}`)
    .digest("hex")
    .slice(0, 16);
  const runtimeDirectory = environment.XDG_RUNTIME_DIR;
  const runtimeRoot =
    process.platform === "linux" &&
    runtimeDirectory !== undefined &&
    isAbsolute(runtimeDirectory)
      ? join(runtimeDirectory, "maia")
      : join(tmpdir(), `maia-${effectiveUserIdentity()}`);
  const stateHome = environment.XDG_STATE_HOME;
  const stateRoot =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "Maia")
      : join(
          stateHome !== undefined && isAbsolute(stateHome)
            ? stateHome
            : join(homedir(), ".local", "state"),
          "maia",
        );
  return {
    hash,
    observability: join(stateRoot, "observability", hash),
    runtime: join(runtimeRoot, hash),
    state: join(stateRoot, "state", hash),
  };
};

/** @param {number} pid */
const processIsAlive = (pid) => {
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
  const pid =
    existsSync(descriptor) && !lstatSync(descriptor).isSymbolicLink()
      ? descriptorPid(descriptor)
      : undefined;
  if (pid !== undefined && processIsAlive(pid)) {
    return { pid, state: "running" };
  }
  return existsSync(join(runtimeDirectory, "instance.lock"))
    ? { state: "unknown" }
    : { state: "stopped" };
};
