import { spawnSync } from "node:child_process";
import process from "node:process";

import {
  gitFixtureLocalEnvironmentVariables,
  isolatedGitFixtureEnvironment,
} from "./testing/git-fixture-environment.mjs";

/**
 * @typedef {Readonly<{
 *   arguments?: ReadonlyArray<string>;
 *   command: string;
 *   cwd: string;
 *   environment?: Readonly<NodeJS.ProcessEnv>;
 *   input?: string;
 *   isolatedGit?: boolean;
 *   maximumBufferBytes?: number;
 *   timeoutMilliseconds?: number;
 * }>} CommandOptions
 */

/**
 * @typedef {Omit<CommandOptions, "command" | "isolatedGit">} IsolatedGitOptions
 */

/**
 * @typedef {Readonly<{
 *   signal: NodeJS.Signals | null;
 *   status: number;
 *   stderr: string;
 *   stdout: string;
 * }>} CommandResult
 */

/** @param {Readonly<{ command: string; result: CommandResult }>} options */
const commandFailure = ({ command, result }) => {
  const detail = result.stderr.trim() || result.stdout.trim();
  const suffix = detail.length > 0 ? `\n${detail}` : "";
  return new Error(`Command failed: ${command}${suffix}`);
};

/** @param {CommandOptions} options */
export const runCommand = ({
  arguments: commandArguments = [],
  command,
  cwd,
  environment = {},
  input,
  isolatedGit = false,
  maximumBufferBytes,
  timeoutMilliseconds,
}) => {
  const mergedEnvironment = { ...process.env, ...environment };
  const childEnvironment = isolatedGit
    ? isolatedGitFixtureEnvironment(mergedEnvironment)
    : mergedEnvironment;
  const result = spawnSync(command, commandArguments, {
    cwd,
    encoding: "utf8",
    env: childEnvironment,
    input,
    maxBuffer: maximumBufferBytes,
    timeout: timeoutMilliseconds,
  });

  if (result.error) throw result.error;
  return {
    signal: result.signal,
    status: result.status ?? 1,
    stderr: result.stderr,
    stdout: result.stdout,
  };
};

/** @param {CommandOptions} options */
export const runChecked = (options) => {
  const result = runCommand(options);
  if (result.status !== 0) {
    throw commandFailure({ command: options.command, result });
  }
  return result.stdout;
};

/** @param {IsolatedGitOptions} options */
export const runIsolatedGit = (options) =>
  runChecked({ ...options, command: "git", isolatedGit: true });

/**
 * Initializes a fixture repository with a fixed identity, because CI runners
 * have no global Git identity and fixtures never read the user's.
 * @param {string} root
 */
export const initializeFixtureRepository = (root) => {
  runIsolatedGit({ arguments: ["init", "--quiet"], cwd: root });
  runIsolatedGit({
    arguments: ["config", "user.email", "tooling-test@example.invalid"],
    cwd: root,
  });
  runIsolatedGit({
    arguments: ["config", "user.name", "Maia tooling test"],
    cwd: root,
  });
};

/**
 * Commits the index with `message` unchanged, the way GitHub writes a
 * squash merge: no newline after the last line.
 * @param {string} root @param {string} message
 */
export const commitVerbatim = (root, message) => {
  const tree = runIsolatedGit({ arguments: ["write-tree"], cwd: root }).trim();
  const commit = runIsolatedGit({
    arguments: ["commit-tree", tree, "-p", "HEAD"],
    cwd: root,
    input: message,
  }).trim();
  runIsolatedGit({ arguments: ["update-ref", "HEAD", commit], cwd: root });
};

/**
 * Git hooks export repository locators such as GIT_DIR; dropping them makes
 * Git act on the repository at `cwd` while keeping the user's Git
 * configuration.
 */
const unlocatedGitEnvironment = Object.fromEntries(
  gitFixtureLocalEnvironmentVariables.map((name) => [name, undefined]),
);

/**
 * Runs Git for the repository at `cwd` and returns its result.
 * @param {IsolatedGitOptions} options
 */
export const runRepositoryGit = (options) =>
  runCommand({
    ...options,
    command: "git",
    environment: { ...options.environment, ...unlocatedGitEnvironment },
  });
