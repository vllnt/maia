import process from "node:process";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { questionExtension } from "./extension.js";
import { makeWorktreeGuardExtension } from "./worktree-guard.js";

/**
 * What a reading worker under the official `pi --mode rpc` loads with `-e`:
 * the question tool and the worktree guard `maia agent --rpc` loads. Maia Node
 * starts Pi in the Session's worktree, so the working directory is the root
 * the guard keeps.
 */
const piRpcWorkerExtension = (pi: ExtensionAPI): void => {
  questionExtension(pi);
  makeWorktreeGuardExtension(process.cwd())(pi);
};

export default piRpcWorkerExtension;
