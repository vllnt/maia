import console from "node:console";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import { skipHint } from "./hook.mjs";

/**
 * The entry point of every `.githooks/` wrapper. It honors
 * `MAIA_SKIP_HOOKS=1` and reports missing dependencies with the fix before
 * it loads the hook, whose checks import Prettier and ESLint.
 */

/** @typedef {(arguments_: ReadonlyArray<string>) => Promise<number>} HookRunner */

/** @type {Readonly<Record<string, () => Promise<HookRunner>>>} */
const hookModules = {
  ["commit-msg"]: async () => {
    const hook = await import("./commit-message.mjs");
    return hook.runCommitMessage;
  },
  ["pre-commit"]: async () => {
    const hook = await import("./pre-commit.mjs");
    return hook.runPreCommit;
  },
  ["pre-push"]: async () => {
    const hook = await import("./pre-push.mjs");
    return hook.runPrePush;
  },
};

/**
 * @param {Readonly<{
 *   arguments_: ReadonlyArray<string>;
 *   environment: Readonly<NodeJS.ProcessEnv>;
 *   load?: Readonly<Record<string, () => Promise<HookRunner>>>;
 *   root: string;
 * }>} input
 * @returns {Promise<number>} the exit code
 */
export const runGitHook = async ({
  arguments_,
  environment,
  load = hookModules,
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
  if (!existsSync(resolve(root, "node_modules", ".modules.yaml"))) {
    console.error(
      `${hook}: dependencies are not installed; run pnpm dev:setup.\n${skipHint(hook)}`,
    );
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
