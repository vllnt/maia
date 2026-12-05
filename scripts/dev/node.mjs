import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import { join } from "node:path";
import process from "node:process";

import {
  isDirectRun,
  repositoryRoot,
  supportsNodeVersion,
} from "./environment.mjs";
import {
  developmentDirectories,
  developmentNodeState,
  ensureIsolation,
  isolatedEnvironment,
} from "./isolation.mjs";

/**
 * `pnpm dev:node` builds this worktree's Maia Node and runs it in the
 * foreground under the worktree's own profile and MAIA_HOME, whichever tool
 * made the worktree. Ctrl-C or a SIGTERM to this process stops it.
 * Run `pnpm maia status` in the same worktree to reach it.
 */

/** @typedef {import("./isolation.mjs").Isolation} Isolation */

/** @param {string} root @param {Readonly<{ profile: string }>} isolation */
export const developmentNodeArguments = (root, isolation) => [
  join(root, "services", "node", "dist", "bin", "maia-node.mjs"),
  "--profile",
  isolation.profile,
];

/** @param {string} root @returns {Isolation} */
export const requireIsolation = (root) => {
  const isolation = ensureIsolation(root);
  if (isolation === undefined) {
    throw new Error(
      "This checkout is not a linked worktree, so a dev Node here would share your real ~/.maia. Run `pnpm dev:node` in a worktree: `pnpm dev:worktree create <name>`, or one from `git worktree add`.",
    );
  }
  return isolation;
};

const build = "run build --filter=@maiaos/node --output-logs=errors-only";

/** The cached turbo build of the Node and what it depends on. @param {string} root */
export const nodeBuildCommand = (root) => ({
  arguments_: build.split(" "),
  command: join(root, "node_modules", ".bin", "turbo"),
});

/** @param {string} root */
export const buildNode = (root) => {
  const { arguments_, command } = nodeBuildCommand(root);
  const result = spawnSync(command, arguments_, {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      "The Node build failed; fix it, or run `pnpm install` if dependencies are missing.",
    );
  }
};

/** @param {string} root @param {Isolation} isolation */
const runNode = async (root, isolation) => {
  const child = spawn(
    process.execPath,
    developmentNodeArguments(root, isolation),
    {
      cwd: root,
      env: isolatedEnvironment(isolation, process.env),
      stdio: "inherit",
    },
  );
  process.on("SIGINT", () => {
    /* Ctrl-C reaches the Node through the terminal's process group. */
  });
  process.on("SIGTERM", () => {
    child.kill("SIGTERM");
  });
  const [code, signal] = /** @type {[number | null, NodeJS.Signals | null]} */ (
    await once(child, "exit")
  );
  return code ?? (signal === null ? 1 : 0);
};

/** @param {string} root */
export const runDevelopmentNode = async (root) => {
  if (!supportsNodeVersion(process.versions.node)) {
    throw new Error("Node 24.22.1 is required.");
  }
  const isolation = requireIsolation(root);
  const directories = developmentDirectories(isolation.profile);
  const current = developmentNodeState(isolation.profile, directories.runtime);
  if (current.state === "running") {
    throw new Error(
      `The dev Node for ${isolation.profile} already runs (pid ${String(current.pid)}).`,
    );
  }
  buildNode(root);
  console.info(
    `Starting the dev Node: profile ${isolation.profile}, MAIA_HOME ${isolation.maiaHome}, state ${directories.state}, runtime ${directories.runtime}. Ctrl-C or SIGTERM stops it.`,
  );
  return runNode(root, isolation);
};

if (isDirectRun(import.meta.url)) {
  try {
    if (process.argv.length > 2) {
      throw new Error("Usage: pnpm dev:node (no arguments).");
    }
    process.exitCode = await runDevelopmentNode(repositoryRoot);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
