import { spawnSync } from "node:child_process";
import process from "node:process";

import {
  cliArtifactPath,
  cliNeedsRebuild,
  rebuildCli,
} from "../cli-launcher.mjs";

import { parseJson } from "./json.mjs";
import { labEnvironment, labNodePaths } from "./record.mjs";

/** This checkout's CLI against one lab Node, in the Node's environment and folder. */

/** @typedef {import("./record.mjs").Lab} Lab */
/** @typedef {import("./record.mjs").LabNode} LabNode */
/** @typedef {Readonly<{ status: number; value: unknown }>} CliResult */
/** @typedef {(node: LabNode, arguments_: ReadonlyArray<string>, options?: Readonly<{ timeout?: number }>) => CliResult} Cli */

/** @param {string} root */
export const ensureCli = (root) => {
  if (cliNeedsRebuild(root)) rebuildCli(root);
};

/**
 * A process that did not start or that timed out, in the CLI's refusal shape:
 * the errno name as the code, and a message that names no path.
 * @param {Error} error
 * @returns {CliResult}
 */
const spawnRefusal = (error) => ({
  status: 1,
  value: {
    error: {
      code: `cli_${String(Reflect.get(error, "code")).toLowerCase()}`,
      message: "The CLI process did not run to completion.",
      retryable: false,
    },
    ok: false,
  },
});

/**
 * Runs a `--json` command on a Node and returns its exit status and the JSON
 * it wrote (stdout on success, stderr on failure). Scenarios take the result as
 * an argument, so a test can replace it.
 * @param {Readonly<{ lab: Lab; root: string }>} target
 * @returns {Cli}
 */
export const bindCli =
  ({ lab, root }) =>
  (node, arguments_, options = {}) => {
    const result = spawnSync(
      process.execPath,
      [
        cliArtifactPath(root),
        "--profile",
        node.profile,
        "--json",
        ...arguments_,
      ],
      {
        cwd: labNodePaths(root, node.name).directory,
        encoding: "utf8",
        env: labEnvironment(node, lab),
        timeout: 120_000,
        ...options,
      },
    );
    if (result.error) return spawnRefusal(result.error);
    const stdout = result.stdout;
    return {
      status: result.status ?? 1,
      value: parseJson(stdout.trim() === "" ? result.stderr : stdout),
    };
  };
