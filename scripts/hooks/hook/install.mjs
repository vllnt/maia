import console from "node:console";
import { existsSync, realpathSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  resolve,
  sep,
} from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { configureHooks } from "../../dev/worktree/setup.mjs";
import { runCommand, runRepositoryGit } from "../../lib/process.mjs";
import { gitFixtureLocalEnvironmentVariables } from "../../lib/testing/git-fixture-environment.mjs";

/**
 * Turns this clone's hooks on after `pnpm install` (the root `prepare`
 * script) and `pnpm dev:worktree create`. It sets the clone's local
 * `core.hooksPath` to `.githooks` when Git has no hooks path, replaces an
 * absolute path to the `.githooks` of one of the clone's own worktrees (it
 * would make every worktree run that checkout's hooks), keeps a foreign hooks
 * path someone chose, and never fails an install or touches global
 * configuration. `pnpm dev:setup` sets the path unconditionally.
 */

/**
 * @typedef {Readonly<
 *   | { status: "configured" | "installed" }
 *   | { previous: string; status: "repaired" }
 *   | { reason: string; status: "kept" | "skipped" }
 * >} HookInstallation
 */

/**
 * `repository`: the relative `.githooks`, so each worktree runs its own.
 * `pinned`: an absolute path to a `.githooks` of this clone: in one of its
 * worktrees, or anywhere below the clone's root (a removed worktree, or the
 * main directory of a bare clone). Tools that create worktrees write such
 * paths. `foreign`: any other path, chosen by someone. `unset`: hooks do not
 * run.
 * @typedef {"foreign" | "pinned" | "repository" | "unset"} HooksPathKind
 */

const hooksPath = ".githooks";
const runningGitReason = "a Git command is running";

/**
 * The real path, resolving the deepest existing ancestor of a missing path
 * (on macOS /var is a link to /private/var).
 * @param {string} path @returns {string}
 */
const canonical = (path) => {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(canonical(parent), basename(path));
};

/** @param {string} path @param {string} directory */
const isWithin = (path, directory) =>
  path === directory || path.startsWith(`${directory}${sep}`);

/**
 * Classifies a configured `core.hooksPath` against the clone's root and
 * worktrees.
 * @param {Readonly<{ cloneRoot?: string; configured: string; worktrees: ReadonlyArray<string> }>} input
 * @returns {HooksPathKind}
 */
export const classifyHooksPath = ({ cloneRoot, configured, worktrees }) => {
  if (configured === "") return "unset";
  if (!isAbsolute(configured)) {
    return normalize(configured).replace(/\/+$/u, "") === hooksPath
      ? "repository"
      : "foreign";
  }
  const directory = resolve(configured);
  if (basename(directory) !== hooksPath) return "foreign";
  const owner = canonical(dirname(directory));
  const inClone =
    cloneRoot !== undefined && isWithin(owner, canonical(cloneRoot));
  return inClone || worktrees.some((worktree) => canonical(worktree) === owner)
    ? "pinned"
    : "foreign";
};

/**
 * A Git value for the repository at `root`, or "" when Git fails.
 * @param {Readonly<{ arguments: ReadonlyArray<string>; isolatedGit: boolean; root: string }>} query
 */
const gitValue = ({ arguments: arguments_, isolatedGit, root }) => {
  const result = isolatedGit
    ? runCommand({
        arguments: arguments_,
        command: "git",
        cwd: root,
        isolatedGit,
      })
    : runRepositoryGit({ arguments: arguments_, cwd: root });
  return result.status === 0 ? result.stdout.trim() : "";
};

/**
 * Why installing here would be wrong, or "": CI needs no hooks; under a
 * running Git command, or in a directory inside another repository, the
 * write could reach the wrong repository.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; isolatedGit: boolean; root: string }>} input
 */
const skipReason = ({ environment, isolatedGit, root }) => {
  if (environment.CI !== undefined && environment.CI !== "") {
    return "CI needs no Git hooks";
  }
  if (
    gitFixtureLocalEnvironmentVariables.some(
      (name) => environment[name] !== undefined,
    )
  ) {
    return runningGitReason;
  }
  const topLevel = gitValue({
    arguments: ["rev-parse", "--show-toplevel"],
    isolatedGit,
    root,
  });
  return topLevel === "" || realpathSync(topLevel) !== realpathSync(root)
    ? "not a Git checkout of its own"
    : "";
};

/**
 * The clone's worktree paths, the main one included, or none when Git fails.
 * @param {Readonly<{ isolatedGit: boolean; root: string }>} query
 * @returns {ReadonlyArray<string>}
 */
export const listWorktreePaths = (query) =>
  gitValue({ ...query, arguments: ["worktree", "list", "--porcelain", "-z"] })
    .split("\0")
    .filter((field) => field.startsWith("worktree "))
    .map((field) => field.slice("worktree ".length));

/**
 * The directory that holds the clone: the parent of a `.git` common
 * directory, or a bare clone's own directory.
 * @param {Readonly<{ isolatedGit: boolean; root: string }>} query
 */
export const cloneRootOf = (query) => {
  const common = gitValue({
    ...query,
    arguments: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
  });
  if (common === "") return "";
  return basename(common) === ".git" ? dirname(common) : common;
};

/**
 * The configured hooks path and its kind for the repository at `root`.
 * @param {Readonly<{ isolatedGit?: boolean; root: string }>} input
 * @returns {Readonly<{ configured: string; kind: HooksPathKind }>}
 */
export const inspectHooksPath = ({ isolatedGit = false, root }) => {
  const query = { isolatedGit, root };
  const configured = gitValue({
    ...query,
    arguments: ["config", "--get", "core.hooksPath"],
  });
  if (configured === "") return { configured, kind: "unset" };
  const cloneRoot = cloneRootOf(query);
  return {
    configured,
    kind: classifyHooksPath({
      ...(cloneRoot === "" ? {} : { cloneRoot }),
      configured,
      worktrees: listWorktreePaths(query),
    }),
  };
};

/**
 * What a configured hooks path means for this clone, for `pnpm dev:doctor`.
 * @param {Readonly<{ configured: string; kind: HooksPathKind }>} hooks
 */
export const describeHooksPath = ({ configured, kind }) => {
  if (kind === "repository") return configured;
  if (kind === "unset") return "not set; hooks do not run";
  return kind === "pinned"
    ? `${configured} pins every worktree to that checkout's hooks; pnpm install replaces it`
    : `${configured} is a foreign hooks path, so Maia's hooks do not run; pnpm install keeps it`;
};

/**
 * @param {Readonly<{ environment?: Readonly<NodeJS.ProcessEnv>; isolatedGit?: boolean; root: string }>} input
 * @returns {HookInstallation}
 */
export const ensureHooks = ({
  environment = process.env,
  isolatedGit = false,
  root,
}) => {
  const reason = skipReason({ environment, isolatedGit, root });
  if (reason !== "") return { reason, status: "skipped" };
  const { configured, kind } = inspectHooksPath({ isolatedGit, root });
  if (kind === "repository") return { status: "installed" };
  if (kind === "foreign") {
    return { reason: `core.hooksPath is ${configured}`, status: "kept" };
  }
  configureHooks({ isolatedGit, root });
  return kind === "pinned"
    ? { previous: configured, status: "repaired" }
    : { status: "configured" };
};

/** @param {HookInstallation} installation */
export const describeInstallation = (installation) => {
  if (installation.status === "configured") {
    return "Git hooks enabled for this clone (core.hooksPath=.githooks); MAIA_SKIP_HOOKS=1 skips them.";
  }
  if (installation.status === "repaired") {
    return `Git hooks repaired: core.hooksPath was ${installation.previous}, which pinned every worktree to one checkout's hooks; it is now .githooks.`;
  }
  if (installation.status === "kept") {
    return `Git hooks not enabled: ${installation.reason}. Run pnpm dev:setup to use .githooks.`;
  }
  return installation.status === "skipped" &&
    installation.reason === runningGitReason
    ? `Git hooks not enabled: ${runningGitReason}. Run pnpm dev:setup once it ends.`
    : "";
};

if (isDirectRun(import.meta.url)) {
  try {
    const message = describeInstallation(ensureHooks({ root: repositoryRoot }));
    if (message !== "") console.info(message);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn(`Git hooks not enabled (${detail}); run pnpm dev:setup.`);
  }
}
