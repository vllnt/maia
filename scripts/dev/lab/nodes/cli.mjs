import { execFile, spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";

import {
  cliArtifactPath,
  cliNeedsRebuild,
  rebuildCli,
} from "../../cli-launcher.mjs";

import { parseJson } from "./json.mjs";
import { labBins, labEnvironment, labNodePaths } from "./record.mjs";
import { shellQuote, writeScript } from "./ssh.mjs";

/** This checkout's CLI against one lab Node, in the Node's environment and folder. */

/** @typedef {import("./record.mjs").Lab} Lab */
/** @typedef {import("./record.mjs").LabNode} LabNode */
/** @typedef {Readonly<{ status: number; value: unknown }>} CliResult */
/** @typedef {Readonly<{ input?: string; signal?: AbortSignal; timeout?: number }>} CliOptions */
/** @typedef {(node: LabNode, arguments_: ReadonlyArray<string>, options?: CliOptions) => CliResult} Cli */
/** @typedef {(node: LabNode, arguments_: ReadonlyArray<string>, options?: CliOptions) => Promise<CliResult>} CliAsync */

/** @param {string} root */
export const ensureCli = (root) => {
  if (cliNeedsRebuild(root)) rebuildCli(root);
};

/**
 * Writes the lab's `maia`, first on every lab process's PATH: it runs this
 * checkout's built CLI with the Node.js that runs the lab, so a Node's worker
 * MCP runs it and never an installed CLI. Returns its path.
 * @param {string} root
 */
export const writeLabMaia = (root) => {
  const [bin = ""] = labBins(root);
  const path = join(bin, "maia");
  const command = [process.execPath, cliArtifactPath(root)].map(shellQuote);
  writeScript(root, path, `#!/bin/sh\nexec ${command.join(" ")} "$@"\n`);
  return path;
};

/**
 * A process that did not start or that timed out, in the CLI's refusal shape:
 * the errno name as the code, and a message that names no path.
 * @param {string} code
 * @returns {CliResult}
 */
const spawnRefusal = (code) => ({
  status: 1,
  value: {
    error: {
      code: `cli_${code.toLowerCase()}`,
      message: "The CLI process did not run to completion.",
      retryable: false,
    },
    ok: false,
  },
});

/** The CLI's exit status and the JSON it wrote (stdout on success, stderr on failure). @param {number} status @param {string} stdout @param {string} stderr @returns {CliResult} */
const answer = (status, stdout, stderr) => ({
  status,
  value: parseJson(stdout.trim() === "" ? stderr : stdout),
});

/** This checkout's CLI for one lab Node: its profile, environment and folder. @param {Readonly<{ lab: Lab; root: string }>} target @param {LabNode} node @param {ReadonlyArray<string>} arguments_ */
export const labCliCommand = ({ lab, root }, node, arguments_) => ({
  arguments_: [cliArtifactPath(root), "--profile", node.profile, ...arguments_],
  options: {
    cwd: labNodePaths(root, node.name).directory,
    env: labEnvironment(node, lab),
  },
});

/** The process to run for one `--json` command. @param {Readonly<{ lab: Lab; root: string }>} target @param {LabNode} node @param {ReadonlyArray<string>} arguments_ */
const invocation = (target, node, arguments_) => {
  const command = labCliCommand(target, node, ["--json", ...arguments_]);
  const options = {
    ...command.options,
    encoding: /** @type {const} */ ("utf8"),
    timeout: 120_000,
  };
  return { arguments_: command.arguments_, options };
};

/**
 * Runs a `--json` command on a Node and returns its exit status and the JSON
 * it wrote. Scenarios take the result as an argument, so a test can replace it.
 * @param {Readonly<{ lab: Lab; root: string }>} target
 * @returns {Cli}
 */
export const bindCli =
  (target) =>
  (node, arguments_, options = {}) => {
    const command = invocation(target, node, arguments_);
    const result = spawnSync(process.execPath, command.arguments_, {
      ...command.options,
      ...options,
    });
    return result.error
      ? spawnRefusal(String(Reflect.get(result.error, "code")))
      : answer(result.status ?? 1, result.stdout, result.stderr);
  };

/**
 * The same command without blocking, so Sessions run side by side. `input`
 * goes to its standard input. An aborted `signal` kills the process and
 * answers `cli_abort_err`.
 * @param {Readonly<{ lab: Lab; root: string }>} target
 * @returns {CliAsync}
 */
export const bindCliAsync =
  (target) =>
  (node, arguments_, { input, signal, timeout = 120_000 } = {}) =>
    new Promise((resolve) => {
      const command = invocation(target, node, arguments_);
      execFile(
        process.execPath,
        command.arguments_,
        { ...command.options, signal, timeout },
        (error, stdout, stderr) => {
          const status = error === null ? 0 : Reflect.get(error, "code");
          resolve(
            typeof status === "number"
              ? answer(status, stdout, stderr)
              : spawnRefusal(typeof status === "string" ? status : "timeout"),
          );
        },
      ).stdin?.end(input);
    });
