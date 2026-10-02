import console from "node:console";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, normalize, resolve } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { configureHooks } from "../dev/setup.mjs";
import { runCommand, runRepositoryGit } from "../lib/process.mjs";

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
 * `pinned`: an absolute path to one of this clone's worktrees' `.githooks`.
 * `foreign`: any other path, chosen by someone. `unset`: hooks do not run.
 * @typedef {"foreign" | "pinned" | "repository" | "unset"} HooksPathKind
 */

const hooksPath = ".githooks";
const runningGitReason = "a Git command is running";

/** @param {string} path */
const canonical = (path) => (existsSync(path) ? realpathSync(path) : path);

/**
 * Classifies a configured `core.hooksPath` against the clone's worktrees.
 * @param {Readonly<{ configured: string; worktrees: ReadonlyArray<string> }>} input
 * @returns {HooksPathKind}
 */
export const classifyHooksPath = ({ configured, worktrees }) => {
  if (configured === "") return "unset";
  if (!isAbsolute(configured)) {
    return normalize(configured).replace(/\/+$/u, "") === hooksPath
      ? "repository"
      : "foreign";
  }
  const directory = resolve(configured);
  if (basename(directory) !== hooksPath) return "foreign";
  const owner = canonical(dirname(directory));
  return worktrees.some((worktree) => canonical(worktree) === owner)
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
    environment.GIT_DIR !== undefined ||
    environment.GIT_WORK_TREE !== undefined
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
  return {
    configured,
    kind: classifyHooksPath({
      configured,
      worktrees: configured === "" ? [] : listWorktreePaths(query),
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
