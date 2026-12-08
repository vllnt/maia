import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";

import { describeInstallation, ensureHooks } from "../hooks/install.mjs";
import { runRepositoryGit } from "../lib/process.mjs";

import {
  expectedPnpmVersion,
  installedPnpmVersion,
  isDirectRun,
  readManifest,
  repositoryRoot,
  supportsNodeVersion,
} from "./environment.mjs";
import {
  assertWorktreeName,
  createProfileName,
  developmentDirectories,
  developmentNodeState,
  developmentProfilePattern,
  ensureIsolation,
  forgetProfile,
  isInside,
  isolatedCliEnvironment,
  isOwnedProfileDirectory,
  profileTemporaryDirectory,
  readIsolation,
  writeIsolation,
} from "./isolation.mjs";
import { busyLabNode, labLock, labRuntimeDirectories } from "./lab/record.mjs";
import { checkoutPortSlot, portBlock } from "./ports.mjs";

/**
 * `pnpm dev:worktree` creates, lists and removes development worktrees. Each
 * one gets its own branch, its own Maia profile and MAIA_HOME (isolation.mjs),
 * its own port block (ports.mjs), dependencies linked from the shared pnpm
 * store, and a Turborepo cache shared with the other dev worktrees. A new
 * worktree starts from `origin/main` unless `--base` names another ref, and
 * none of its files or directories is writable by group or others.
 */

/** @typedef {import("./isolation.mjs").Isolation} Isolation */
/** @typedef {import("./isolation.mjs").ProfileDirectories} ProfileDirectories */
/** @typedef {Readonly<{ branch?: string; isolation?: Isolation; path: string }>} WorktreeEntry */

const usage = `Usage:
  pnpm dev:worktree create <name> [--base <ref>] [--branch <branch>] [--path <dir>]
  pnpm dev:worktree list
  pnpm dev:worktree remove <name> [--force]
  pnpm dev:worktree adopt
  pnpm dev:worktree env
create starts from origin/main unless --base names another ref.
adopt gives the checkout it runs in the shared Turborepo cache, the
dependencies, and files group and others cannot write.
env prints the shell exports that make a plain maia in this worktree reach
its own Node: eval "$(pnpm -s -w dev:worktree env)".`;

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) =>
  runRepositoryGit({ arguments: arguments_, cwd: root });

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const gitChecked = (root, arguments_) => {
  const result = git(root, arguments_);
  if (result.status !== 0) {
    throw new Error(
      `git ${arguments_.join(" ")} failed:\n${(result.stderr || result.stdout).trim()}`,
    );
  }
  return result.stdout.trim();
};

/** @param {string} root @returns {ReadonlyArray<WorktreeEntry>} */
export const listWorktrees = (root) =>
  gitChecked(root, ["worktree", "list", "--porcelain", "-z"])
    .split("\0\0")
    .filter((block) => block.length > 0)
    .map((block) => {
      const fields = block.split("\0");
      const path = fields.find((field) => field.startsWith("worktree "));
      const branch = fields.find((field) => field.startsWith("branch "));
      if (path === undefined) throw new Error("git worktree list is invalid.");
      const location = path.slice("worktree ".length);
      const isolation = (() => {
        try {
          return readIsolation(location);
        } catch {
          return;
        }
      })();
      return {
        ...(branch === undefined
          ? {}
          : { branch: branch.slice("branch refs/heads/".length) }),
        ...(isolation === undefined ? {} : { isolation }),
        path: location,
      };
    });

/**
 * Whether `pnpm dev:worktree create` made the worktree, so this tooling owns
 * its checkout and may remove it. Another tool owns a worktree with no
 * isolation or an adopted one.
 * @param {WorktreeEntry} entry
 */
export const ownsCheckout = ({ isolation }) =>
  isolation !== undefined && isolation.adopted !== true;

/**
 * Where worktrees share Turborepo cache entries. Entries are content-addressed
 * and a corrupt or concurrently written entry is a cache miss, so sharing is
 * safe; MAIA_DEV_TURBO_CACHE overrides the location.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
export const sharedTurboCacheDirectory = (environment) => {
  const override = environment.MAIA_DEV_TURBO_CACHE;
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) {
      throw new Error("MAIA_DEV_TURBO_CACHE must be an absolute path.");
    }
    return override;
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Caches", "maia-os", "turbo");
  }
  const cacheHome = environment.XDG_CACHE_HOME;
  return join(
    cacheHome !== undefined && isAbsolute(cacheHome)
      ? cacheHome
      : join(homedir(), ".cache"),
    "maia-os",
    "turbo",
  );
};

/**
 * Links `.cache/turbo` to the shared cache. A private cache directory, which a
 * build leaves in a worktree that never had the link, first gives the shared
 * cache the entries it lacks; an existing link stays.
 * @param {string} worktree @param {string} shared
 */
export const linkTurboCache = (worktree, shared) => {
  mkdirSync(shared, { mode: 0o700, recursive: true });
  mkdirSync(join(worktree, ".cache"), { recursive: true });
  const link = join(worktree, ".cache", "turbo");
  const existing = lstatSync(link, { throwIfNoEntry: false });
  if (existing?.isDirectory() === true) {
    cpSync(link, shared, { force: false, recursive: true });
    rmSync(link, { recursive: true });
  }
  if (existing === undefined || existing.isDirectory()) {
    symlinkSync(shared, link, "dir");
  }
  return link;
};

/**
 * Removes the group and world write bits from a worktree's files and
 * directories, and skips every symlink with its target: the Turborepo cache
 * behind `.cache/turbo` belongs to all dev worktrees. Git and the install
 * create files under the caller's umask, where 0002 gives 0664, and the
 * install copies a file from the shared pnpm store with the store's mode,
 * which holds those bits once an install ran under that umask.
 * `packageImportMethod: clone-or-copy` (pnpm-workspace.yaml) never hard-links
 * a file to the store, so this changes nothing outside the worktree.
 * @param {string} path
 * @returns {void}
 */
const restrictWriteAccess = (path) => {
  const stats = lstatSync(path);
  if ((stats.mode & 0o022) !== 0) chmodSync(path, stats.mode & 0o7755);
  if (!stats.isDirectory()) return;
  readdirSync(path, { withFileTypes: true })
    .filter((entry) => !entry.isSymbolicLink())
    .forEach((entry) => {
      restrictWriteAccess(join(path, entry.name));
    });
};

/** @param {string} worktree */
const installDependencies = (worktree) => {
  /** @param {ReadonlyArray<string>} extra */
  const install = (extra) =>
    spawnSync(
      "pnpm",
      ["install", "--frozen-lockfile", "--ignore-scripts", ...extra],
      { cwd: worktree, stdio: "inherit" },
    ).status;
  if (install(["--offline"]) !== 0) {
    console.warn("The shared pnpm store lacks a package; retrying online.");
    if (install(["--prefer-offline"]) !== 0) {
      throw new Error(`pnpm install failed in ${worktree}.`);
    }
  }
  try {
    const hooks = describeInstallation(ensureHooks({ root: worktree }));
    if (hooks !== "") console.info(hooks);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn(`Git hooks not enabled (${detail}); run pnpm dev:setup.`);
  }
};

/** @param {string} root */
const assertToolchain = (root) => {
  const expected = expectedPnpmVersion(readManifest(root));
  const actual = installedPnpmVersion(root);
  if (!supportsNodeVersion(process.versions.node)) {
    throw new Error(
      `Node 24.22.1 is required; found ${process.versions.node}.`,
    );
  }
  if (actual !== expected) {
    throw new Error(`pnpm ${expected} is required; found ${actual}.`);
  }
};

/**
 * @typedef {Readonly<{
 *   base?: string;
 *   branch?: string;
 *   environment: Readonly<NodeJS.ProcessEnv>;
 *   install?: (worktree: string) => void;
 *   name: string;
 *   path?: string;
 *   root: string;
 * }>} CreateOptions
 */

const defaultBase = "origin/main";

/** @param {string} root @param {string} name */
const defaultWorktreePath = (root, name) => {
  const main = listWorktrees(root)[0]?.path ?? root;
  return join(dirname(main), `${basename(main)}-worktrees`, name);
};

/** @param {string} root @param {string} branch */
const branchExists = (root, branch) =>
  git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])
    .status === 0;

/** @param {CreateOptions} options */
const planCreation = ({ base = defaultBase, branch, name, path, root }) => {
  assertWorktreeName(name);
  const location = resolve(path ?? defaultWorktreePath(root, name));
  const target = branch ?? `wt/${name}`;
  const named = listWorktrees(root).filter(ownsCheckout);
  if (named.some(({ isolation }) => isolation?.name === name)) {
    throw new Error(
      `A dev worktree named "${name}" already exists; pick another name or remove it with pnpm dev:worktree remove ${name}.`,
    );
  }
  if (existsSync(location)) {
    throw new Error(`${location} already exists; pass --path or another name.`);
  }
  if (branch === undefined && branchExists(root, target)) {
    throw new Error(
      `Branch ${target} already exists; pass --branch ${target} to check it out or pick another name.`,
    );
  }
  const create = !branchExists(root, target);
  if (
    create &&
    git(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`])
      .status !== 0
  ) {
    throw new Error(
      `${base} was not found; run git fetch origin or pass --base <ref>.`,
    );
  }
  return { base, create, location, target };
};

/**
 * A base without isolation support would give the worktree a `pnpm maia`
 * that ignores the isolation and uses the real ~/.maia.
 * @param {string} location @param {string} base
 */
const assertIsolationSupport = (location, base) => {
  if (!existsSync(join(location, "scripts", "dev", "isolation.mjs"))) {
    throw new Error(
      `${base} predates dev worktree isolation, so its pnpm maia would use your real ~/.maia; pick a newer --base.`,
    );
  }
};

/** @param {CreateOptions} options */
export const createWorktree = (options) => {
  const { environment, install = installDependencies, name, root } = options;
  const plan = planCreation(options);
  const branchArguments = plan.create
    ? ["-b", plan.target, plan.location, plan.base]
    : [plan.location, plan.target];
  gitChecked(root, ["worktree", "add", ...branchArguments]);
  try {
    assertIsolationSupport(plan.location, plan.base);
    linkTurboCache(plan.location, sharedTurboCacheDirectory(environment));
    const isolation = writeIsolation(plan.location, {
      name,
      portSlot: checkoutPortSlot(plan.location),
      profile: createProfileName(name),
    });
    install(plan.location);
    restrictWriteAccess(plan.location);
    return { branch: plan.target, isolation, path: plan.location };
  } catch (error) {
    git(root, ["worktree", "remove", "--force", plan.location]);
    if (plan.create) git(root, ["branch", "-D", plan.target]);
    throw error;
  }
};

/**
 * Gives an existing checkout what `create` gives a new one after
 * `git worktree add`: the shared Turborepo cache, the dependencies, no file
 * that group or others can write and, in a linked worktree, its isolation. A
 * worktree another tool made starts with a private, empty cache, and under a
 * umask of 0002 with files the Node build refuses.
 * @param {Readonly<{
 *   environment: Readonly<NodeJS.ProcessEnv>;
 *   install?: (worktree: string) => void;
 *   path: string;
 * }>} options
 */
export const adoptWorktree = ({
  environment,
  install = installDependencies,
  path,
}) => {
  const cache = sharedTurboCacheDirectory(environment);
  linkTurboCache(path, cache);
  const isolation = ensureIsolation(path);
  install(path);
  restrictWriteAccess(path);
  return { cache, ...(isolation === undefined ? {} : { isolation }), path };
};

/**
 * Deletes a dev profile's Node state, observability and runtime directories
 * and Session temporary folders (a lab Node's runtime directory too), which live outside the worktree until
 * the single-home layout moves them into MAIA_HOME.
 * @param {ReadonlyArray<ProfileDirectories>} directories
 */
export const removeProfileState = (directories) =>
  directories
    .flatMap((entry) => [
      { anchor: entry.anchors.state, hash: entry.hash, path: entry.state },
      {
        anchor: entry.anchors.state,
        hash: entry.hash,
        path: entry.observability,
      },
      { anchor: entry.anchors.runtime, hash: entry.hash, path: entry.runtime },
      {
        anchor: entry.anchors.runtime,
        hash: entry.hash,
        path: profileTemporaryDirectory(entry),
      },
    ])
    .filter(({ anchor, hash, path }) =>
      isOwnedProfileDirectory(anchor, path, hash),
    )
    .map(({ path }) => {
      rmSync(path, { force: true, recursive: true });
      return path;
    });

/**
 * A lab Node that runs, or stays unknown without `--force`, blocks removal.
 * @param {Readonly<{ force: boolean; isolation: Isolation; path: string }>} input
 */
const assertLabStopped = ({ force, isolation, path }) => {
  const lab = busyLabNode(path);
  if (lab?.state === "running" || (lab !== undefined && !force)) {
    const forced =
      lab.state === "running" ? "" : ", or pass --force after a crash";
    throw new Error(
      `The lab Node ${lab.name} of ${isolation.profile} is ${lab.state}; run pnpm dev:lab down in ${path} first${forced}.`,
    );
  }
};

/** @param {string} path @param {boolean} force */
const assertCommitted = (path, force) => {
  const changes = gitChecked(path, [
    "status",
    "--porcelain",
    "--untracked-files=normal",
  ]);
  if (changes.length > 0 && !force) {
    throw new Error(
      `${path} has uncommitted changes; commit them or pass --force to discard them.`,
    );
  }
};

/**
 * @param {Readonly<{ directories: ProfileDirectories; force: boolean; isolation: Isolation; path: string }>} input
 */
const assertRemovable = ({ directories, force, isolation, path }) => {
  if (isInside(process.cwd(), path)) {
    throw new Error(`Leave ${path} before removing it.`);
  }
  const node = developmentNodeState(isolation.profile, directories.runtime);
  if (node.state === "running") {
    throw new Error(
      `The dev Node for ${isolation.profile} still runs (pid ${String(node.pid)}); stop it first.`,
    );
  }
  if (node.state === "unknown" && !force) {
    throw new Error(
      `The dev Node lock for ${isolation.profile} remains (starting or crashed); stop the Node or pass --force.`,
    );
  }
  assertLabStopped({ force, isolation, path });
};

/**
 * The linked dev worktree of that name that `create` made, with its
 * isolation.
 * @param {string} root @param {string} name
 * @returns {WorktreeEntry & Readonly<{ isolation: Isolation }>}
 */
const requireDevelopmentWorktree = (root, name) => {
  assertWorktreeName(name);
  const entry = listWorktrees(root)
    .slice(1)
    .filter(ownsCheckout)
    .find(({ isolation }) => isolation?.name === name);
  if (entry?.isolation === undefined) {
    throw new Error(
      `No dev worktree named "${name}"; pnpm dev:worktree list shows them. If its directory was deleted, run git worktree prune.`,
    );
  }
  const { branch, isolation, path } = entry;
  if (!developmentProfilePattern.test(isolation.profile)) {
    throw new Error(`${path} has no dev profile; remove it with git worktree.`);
  }
  return { ...(branch === undefined ? {} : { branch }), isolation, path };
};

/** A `verify` callback vetoed the removal: the worktree stays, and nothing failed. */
export class RemovalVetoed extends Error {}

/** @param {string} path @param {((path: string) => string | undefined) | undefined} verify */
const assertVerified = (path, verify) => {
  const reason = verify?.(path);
  if (reason !== undefined) throw new RemovalVetoed(reason);
};

/**
 * Removes a dev worktree under its lab lock, so no `pnpm dev:lab up` starts a
 * Node between the stopped check and the removal. Without `force`, Git refuses
 * modified or untracked files. `verify` gets the path found for `name`, runs
 * last, right before Git removes it, and keeps the worktree by returning a
 * reason, which this throws as a `RemovalVetoed`. With a `verify`, changed
 * work keeps the worktree through that reason, not the uncommitted-changes
 * error.
 * @param {Readonly<{
 *   force: boolean;
 *   locate?: (profile: string) => ProfileDirectories;
 *   name: string;
 *   root: string;
 *   verify?: (path: string) => string | undefined;
 * }>} options
 */
export const removeWorktree = ({
  force,
  locate = developmentDirectories,
  name,
  root,
  verify,
}) => {
  const { branch, isolation, path } = requireDevelopmentWorktree(root, name);
  const release = labLock(path);
  try {
    const directories = locate(isolation.profile);
    assertRemovable({ directories, force, isolation, path });
    if (verify === undefined) assertCommitted(path, force);
    const labRuntimes = labRuntimeDirectories(path);
    assertVerified(path, verify);
    const forced = force ? ["--force"] : [];
    gitChecked(root, ["worktree", "remove", ...forced, path]);
    const removed = removeProfileState([directories, ...labRuntimes]);
    forgetProfile(root, isolation.profile);
    return { branch, path, removed };
  } finally {
    release();
  }
};

/** @typedef {Readonly<{ base?: string; branch?: string; path?: string }>} CreateFlags */

/**
 * @typedef {Readonly<
 *   | { command: "adopt" }
 *   | { command: "env" }
 *   | { command: "list" }
 *   | { command: "create"; name: string; options: CreateFlags }
 *   | { command: "remove"; force: boolean; name: string }
 * >} WorktreeCommand
 */

/**
 * @param {ReadonlyArray<string>} tokens @param {CreateFlags} parsed
 * @returns {CreateFlags}
 */
const parseCreateOptions = (tokens, parsed) => {
  const [token, value, ...rest] = tokens;
  if (token === undefined) return parsed;
  if (
    (token === "--base" || token === "--branch" || token === "--path") &&
    value !== undefined &&
    !value.startsWith("-")
  ) {
    return parseCreateOptions(rest, { ...parsed, [token.slice(2)]: value });
  }
  throw new Error(`Unknown or incomplete option: ${token}\n${usage}`);
};

/** @param {ReadonlyArray<string>} arguments_ @returns {WorktreeCommand} */
export const parseWorktreeArguments = (arguments_) => {
  const [command, name, ...rest] = arguments_;
  if (
    (command === "list" || command === "adopt" || command === "env") &&
    name === undefined
  ) {
    return { command };
  }
  if (command === "create" && name !== undefined) {
    return {
      command,
      name: assertWorktreeName(name),
      options: parseCreateOptions(rest, {}),
    };
  }
  if (
    command === "remove" &&
    name !== undefined &&
    rest.length <= 1 &&
    rest.every((token) => token === "--force")
  ) {
    return {
      command,
      force: rest.length === 1,
      name: assertWorktreeName(name),
    };
  }
  throw new Error(usage);
};

/** @param {string} root */
const printList = (root) => {
  const entries = listWorktrees(root).flatMap(({ branch, isolation, path }) =>
    isolation === undefined ? [] : [{ branch, isolation, path }],
  );
  if (entries.length === 0) {
    console.info(
      "No dev worktrees. Create one with pnpm dev:worktree create <name>.",
    );
  }
  entries.forEach(({ branch, isolation, path }) => {
    const node = developmentNodeState(
      isolation.profile,
      developmentDirectories(isolation.profile).runtime,
    );
    const ports = portBlock(isolation.portSlot);
    console.info(
      `${isolation.name}\t${branch ?? "(detached)"}\t${isolation.profile}\tnode ${node.state}\tports ${String(ports.first)}-${String(ports.last)}\t${path}`,
    );
  });
};

/** @param {string} root @param {string} name @param {boolean} force */
const runRemove = (root, name, force) => {
  const result = removeWorktree({ force, name, root });
  console.info(`Removed ${result.path}.`);
  result.removed.forEach((path) => {
    console.info(`Removed dev Node data ${path}.`);
  });
  console.info(
    `Branch ${result.branch ?? "(none)"} is kept; delete it with git branch -d once merged.`,
  );
};

/** @param {string} root @param {string} name @param {CreateFlags} options */
const runCreate = (root, name, options) => {
  assertToolchain(root);
  const created = createWorktree({
    ...options,
    environment: process.env,
    name,
    root,
  });
  const ports = portBlock(created.isolation.portSlot);
  console.info(`Created ${created.path} on branch ${created.branch}.
  Maia profile: ${created.isolation.profile}
  MAIA_HOME:    ${created.isolation.maiaHome}
  Ports:        ${String(ports.first)}-${String(ports.last)} (Node Sessions ${ports.nodeLeaseRange})
Next:
  cd ${created.path}
  pnpm dev:node            # build and run this worktree's Node
  pnpm maia status         # in another terminal; reaches that Node
  pnpm check:changed       # local gate for this branch, tests included`);
};

/** @param {string} root */
const runAdopt = (root) => {
  assertToolchain(root);
  const adopted = adoptWorktree({ environment: process.env, path: root });
  const profile = adopted.isolation?.profile;
  console.info(
    `Adopted ${adopted.path}: .cache/turbo links to ${adopted.cache}, dependencies are installed, and group and others can write no file.${profile === undefined ? "" : ` Its Maia profile is ${profile}.`}`,
  );
};

/** One POSIX shell word: single-quoted, any single quote closed and escaped. @param {string} value */
const shellWord = (value) => `'${value.replaceAll("'", String.raw`'\''`)}'`;

/**
 * The exports that make a plain `maia` in the linked worktree at `root` reach
 * that worktree's Node, as `pnpm maia` does: its profile, its MAIA_HOME and
 * the runtime folder its Node lives under. A main checkout has no dev profile,
 * so it refuses rather than print nothing a shell would mistake for success.
 * @param {string} root @param {Readonly<NodeJS.ProcessEnv>} [inherited]
 * @returns {string}
 */
export const worktreeExports = (root, inherited = {}) => {
  const isolation = ensureIsolation(root);
  if (isolation === undefined) {
    throw new Error(
      "This checkout is not a linked worktree, so it has no dev profile to export. Run it in one from pnpm dev:worktree create <name>.",
    );
  }
  const environment = isolatedCliEnvironment(isolation, inherited);
  return Object.entries(environment)
    .filter(([name, value]) => value !== undefined && inherited[name] !== value)
    .map(([name, value]) => `export ${name}=${shellWord(value ?? "")}`)
    .sort()
    .join("\n");
};

/** @param {ReadonlyArray<string>} arguments_ @param {string} root */
const runWorktreeCommand = (arguments_, root) => {
  const parsed = parseWorktreeArguments(arguments_);
  switch (parsed.command) {
    case "adopt":
      runAdopt(root);
      break;
    case "create":
      runCreate(root, parsed.name, parsed.options);
      break;
    case "env":
      console.info(worktreeExports(root));
      break;
    case "list":
      printList(root);
      break;
    case "remove":
      runRemove(root, parsed.name, parsed.force);
  }
};

if (isDirectRun(import.meta.url)) {
  try {
    runWorktreeCommand(process.argv.slice(2), repositoryRoot);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
