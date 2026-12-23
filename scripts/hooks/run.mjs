import console from "node:console";
import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import { skipHint } from "./hook/hook.mjs";

/**
 * The entry point of every `.githooks/` wrapper. It honors
 * `MAIA_SKIP_HOOKS=1` and reports missing dependencies with the fix before
 * it loads the hook, whose checks import Prettier and ESLint.
 */

/** @typedef {(arguments_: ReadonlyArray<string>) => Promise<number>} HookRunner */

const minimumNodeMajor = 24;

/**
 * Where a `root/node_modules` link points, or "". A worktree
 * whose dependencies link to another checkout's must not run pnpm: pnpm
 * rewrites that shared directory and can remove it.
 * @param {string} root
 */
export const linkedDependencies = (root) => {
  const link = resolve(root, "node_modules");
  return lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() === true
    ? resolve(dirname(link), readlinkSync(link))
    : "";
};

/**
 * What keeps the hooks from running here, or "".
 * @param {Readonly<{ nodeVersion: string; root: string }>} context
 */
const setupProblem = ({ nodeVersion, root }) => {
  if (Number(nodeVersion.split(".", 1)[0]) < minimumNodeMajor) {
    return `Git runs Node ${nodeVersion} from its PATH; the hooks need Node ${String(minimumNodeMajor)} (.node-version).`;
  }
  const linked = linkedDependencies(root);
  if (linked !== "") {
    return `node_modules links to ${linked}, another checkout's dependencies, which pnpm here would rewrite or remove; give this worktree its own: node scripts/dev/worktree/worktree.mjs adopt replaces the link with pnpm install --offline --frozen-lockfile.`;
  }
  return existsSync(resolve(root, "node_modules", ".modules.yaml"))
    ? ""
    : "dependencies are not installed; run pnpm dev:setup.";
};

/** @type {Readonly<Record<string, () => Promise<HookRunner>>>} */
const hookModules = {
  ["commit-msg"]: async () => {
    const hook = await import("./hook/commit-message.mjs");
    return hook.runCommitMessage;
  },
  ["pre-commit"]: async () => {
    const hook = await import("./staged-files/pre-commit.mjs");
    return hook.runPreCommit;
  },
  ["pre-push"]: async () => {
    const hook = await import("./staged-files/pre-push.mjs");
    return hook.runPrePush;
  },
};

/**
 * @param {Readonly<{
 *   arguments_: ReadonlyArray<string>;
 *   environment: Readonly<NodeJS.ProcessEnv>;
 *   load?: Readonly<Record<string, () => Promise<HookRunner>>>;
 *   nodeVersion?: string;
 *   root: string;
 * }>} input
 * @returns {Promise<number>} the exit code
 */
export const runGitHook = async ({
  arguments_,
  environment,
  load = hookModules,
  nodeVersion = process.versions.node,
  root,
}) => {
  const [hook = "", ...rest] = arguments_;
  const loader = Object.hasOwn(load, hook) ? load[hook] : undefined;
  if (loader === undefined) {
    console.error(`Unknown Git hook ${JSON.stringify(hook)}.`);
    return 1;
  }
  if (environment.MAIA_SKIP_HOOKS === "1") {
    console.error(`${hook}: skipped because MAIA_SKIP_HOOKS=1.`);
    return 0;
  }
  const problem = setupProblem({ nodeVersion, root });
  if (problem !== "") {
    console.error(`${hook}: ${problem}\n${skipHint(hook)}`);
    return 1;
  }
  return (await loader())(rest);
};

if (isDirectRun(import.meta.url)) {
  process.exitCode = await runGitHook({
    arguments_: process.argv.slice(2),
    environment: process.env,
    root: repositoryRoot,
  });
}
