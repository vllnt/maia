import console from "node:console";
import { realpathSync } from "node:fs";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { configureHooks } from "../dev/setup.mjs";
import { runCommand, runRepositoryGit } from "../lib/process.mjs";

/**
 * Turns this clone's hooks on after `pnpm install` (the root `prepare`
 * script) and `pnpm dev:worktree create`. It sets the clone's local
 * `core.hooksPath` to `.githooks` when Git has no hooks path, keeps a hooks
 * path someone chose, and never fails an install or touches global
 * configuration. `pnpm dev:setup` sets the path unconditionally.
 */

/**
 * @typedef {Readonly<
 *   | { status: "configured" | "installed" }
 *   | { reason: string; status: "kept" | "skipped" }
 * >} HookInstallation
 */

const hooksPath = ".githooks";
const runningGitReason = "a Git command is running";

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
  const query = { isolatedGit, root };
  const configured = gitValue({
    ...query,
    arguments: ["config", "--get", "core.hooksPath"],
  });
  if (configured === hooksPath) return { status: "installed" };
  if (configured !== "") {
    return { reason: `core.hooksPath is ${configured}`, status: "kept" };
  }
  configureHooks({ isolatedGit, root });
  return { status: "configured" };
};

/** @param {HookInstallation} installation */
export const describeInstallation = (installation) => {
  if (installation.status === "configured") {
    return "Git hooks enabled for this clone (core.hooksPath=.githooks); MAIA_SKIP_HOOKS=1 skips them.";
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
