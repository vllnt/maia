import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import process from "node:process";
import { text } from "node:stream/consumers";
import { setImmediate } from "node:timers/promises";
import { URL } from "node:url";

import { cliArtifactPath } from "../../cli-launcher.mjs";

import { bindCli } from "./cli.mjs";
import { parseJson, pick } from "./json.mjs";
import {
  inheritedEnvironment,
  inheritedNames,
  labEnvironment,
  labNodePaths,
} from "./record.mjs";

/**
 * `pnpm dev:lab connect` points every lab Node at the owner's model proxy as a
 * gateway Connection and approves the Codex and Claude Code executables. The
 * proxy, key command and models come from the local environment alone. The key
 * goes from the key command's stdout to the CLI's stdin and into the Node's
 * custody file, never through an argument, environment, log or evidence (D-133).
 */

/** @typedef {import("./record.mjs").Lab} Lab */
/** @typedef {import("./record.mjs").LabNode} LabNode */
/** @typedef {import("./cli.mjs").Cli} Cli */
/** @typedef {Readonly<{ claudeModel: string; codexModel: string; gatewayUrl: string; keyCommand: string }>} LabConfiguration */
/** @typedef {Readonly<{ configuration: LabConfiguration; lab: Lab; node: LabNode; root: string }>} ConnectOptions */
/** @typedef {Readonly<{ claude: string; codex: string; key: string }>} ConnectResult */

export const gatewayName = "lab";
const variables = {
  claudeModel: "MAIA_LAB_CLAUDE_MODEL",
  codexModel: "MAIA_LAB_CODEX_MODEL",
  gatewayUrl: "MAIA_LAB_GATEWAY_URL",
  keyCommand: "MAIA_LAB_GATEWAY_KEY_COMMAND",
};
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/u;
const commandTimeoutMilliseconds = 30_000;

/** @param {string} path */
const keyCommandMetadata = (path) => {
  try {
    return isAbsolute(path)
      ? lstatSync(path, { throwIfNoEntry: false })
      : undefined;
  } catch {
    return;
  }
};

/** The mode of a file of your own, refused for its mode, with the fix; empty for any other file. @param {import("node:fs").Stats} metadata */
const modeFix = (metadata) =>
  metadata.isFile() && metadata.uid === process.getuid?.()
    ? ` It has mode ${(metadata.mode & 0o777).toString(8).padStart(4, "0")}: run chmod 700 on it, or on a wrapper of your own that execs it.`
    : "";

/**
 * The key command must be an executable regular file this user owns, mode 0700
 * or stricter, no symbolic link. A file system error reads as the same refusal,
 * so no message names the path; a file refused for its mode alone gets the mode
 * and the fix.
 * @param {string} path
 */
export const assertKeyCommand = (path) => {
  const metadata = keyCommandMetadata(path);
  if (
    metadata === undefined ||
    !metadata.isFile() ||
    metadata.uid !== process.getuid?.() ||
    (metadata.mode & 0o077) !== 0 ||
    (metadata.mode & 0o100) === 0
  ) {
    throw new Error(
      `MAIA_LAB_GATEWAY_KEY_COMMAND must be an absolute path to an executable regular file you own, with mode 0700 or stricter and no symbolic link.${metadata === undefined ? "" : modeFix(metadata)}`,
    );
  }
};

/** @param {string} value */
const isPlainUrl = (value) => {
  try {
    const { password, username } = new URL(value);
    return username === "" && password === "";
  } catch {
    return false;
  }
};

/**
 * The lab's gateway, key command and models, from the local environment.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {LabConfiguration}
 */
export const readLabConfiguration = (environment) => {
  const missing = Object.values(variables).filter(
    (name) => (environment[name] ?? "") === "",
  );
  if (missing.length > 0) {
    throw new Error(
      `connect and scenario smoke need ${missing.join(", ")} in your local environment: the gateway URL, an absolute path to the key command, and one Codex and one Claude model. No file in the repository holds them.`,
    );
  }
  const claudeModel = environment[variables.claudeModel] ?? "";
  const codexModel = environment[variables.codexModel] ?? "";
  const gatewayUrl = environment[variables.gatewayUrl] ?? "";
  const keyCommand = environment[variables.keyCommand] ?? "";
  if (!modelPattern.test(claudeModel) || !modelPattern.test(codexModel)) {
    throw new Error("The lab models must be model ids, not options.");
  }
  if (!isPlainUrl(gatewayUrl)) {
    throw new Error("MAIA_LAB_GATEWAY_URL must be a URL without credentials.");
  }
  assertKeyCommand(keyCommand);
  return { claudeModel, codexModel, gatewayUrl, keyCommand };
};

/** Removes the lab variables, so no later tool (build, lsof) inherits them. @param {NodeJS.ProcessEnv} environment */
export const scrubLabEnvironment = (environment) => {
  Object.values(variables).forEach((name) => {
    Reflect.deleteProperty(environment, name);
  });
};

/** A CLI failure as exit status and error code, never its message, which can name a host or path. @param {import("./cli.mjs").CliResult} result */
export const failure = ({ status, value }) => {
  const code = pick(value, "error", "code");
  return `exit ${String(status)}${typeof code === "string" ? ` ${code}` : ""}`;
};

/** `failure` plus the Node's message, for the terminal and never for evidence. @param {import("./cli.mjs").CliResult} result */
const refusal = (result) => {
  const message = pick(result.value, "error", "message");
  return `${failure(result)}${typeof message === "string" ? `: ${message}` : ""}`;
};

/**
 * Starts `maia login gateway` for a Node, reading the key from `input`; a
 * second run replays the first under the same command id.
 * @param {ConnectOptions & Readonly<{ input: import("node:stream").Readable }>} options
 */
const spawnLogin = ({ configuration, input, lab, node, root }) =>
  spawn(
    process.execPath,
    [
      cliArtifactPath(root),
      "--json",
      "--profile",
      node.profile,
      "login",
      "gateway",
      "--name",
      gatewayName,
      "--base-url",
      configuration.gatewayUrl,
      "--api-key-stdin",
      "--command-id",
      `lab-gateway-${node.profile}`,
    ],
    {
      cwd: labNodePaths(root, node.name).directory,
      env: labEnvironment(node, lab),
      stdio: [input, "pipe", "pipe"],
      timeout: commandTimeoutMilliseconds,
    },
  );

/** A spawn error names the command's path, so the report leaves it out. */
const unstartable = () => {
  throw new Error("The key command or the login command could not be started.");
};

/**
 * Why storing the key failed, from both exits; undefined when both succeeded.
 * SIGTERM is the key command's 30 s timeout. A login that failed while the key
 * command still ran failed on its own, whatever the key command's end: losing
 * its reader ends one with SIGPIPE, or, where the process ignores SIGPIPE,
 * with an exit code. Otherwise a key command's exit code of its own is its
 * failure, where the HOME hint applies.
 * @param {Readonly<{ keySignal?: NodeJS.Signals | null; keyStatus?: number | null; login: string; loginFirst?: boolean; loginStatus?: number | null }>} exits
 * @returns {string | undefined}
 */
export const keyFailure = ({
  keySignal,
  keyStatus,
  login,
  loginFirst,
  loginStatus,
}) => {
  if (keyStatus === 0 && loginStatus === 0) return;
  if (keySignal === "SIGTERM") {
    return `the key command did not finish within ${String(commandTimeoutMilliseconds / 1000)} s (login ${login}).`;
  }
  if (keyStatus === 0 || (loginFirst === true && loginStatus !== 0)) {
    return `login ${login}.`;
  }
  if (typeof keyStatus !== "number") {
    return `the key command ended with ${String(keySignal)} (login ${login}).`;
  }
  const stored =
    loginStatus === 0
      ? "the login stored what it printed, so check that key"
      : `the login read no key and nothing was stored (login ${login})`;
  return `key command exit ${String(keyStatus)}, so ${stored}. The key command runs without HOME, with no shell and only ${inheritedNames.join(", ")} from your environment; a command that reads under your home needs a 0700 wrapper of your own that sets HOME and execs it.`;
};

/**
 * Whether the login still ran, its output open, when the turn of the event
 * loop that brought the key command's exit was over. A login closes its input
 * and output together, before its own exit arrives, and a key command that
 * loses its reader ends at once after it; so an exit or end of output in that
 * turn counts as the login's first, while a login whose key ended still has
 * to read the end of its input and fail.
 * @param {Promise<unknown>} keyExit @param {import("node:child_process").ChildProcess} login
 */
const keyEndedFirst = async (keyExit, login) => {
  await keyExit;
  await setImmediate();
  return (
    login.exitCode === null &&
    login.signalCode === null &&
    login.stdout?.readableEnded !== true
  );
};

/**
 * Runs `maia login gateway` with the key command's stdout as the CLI's stdin,
 * so the key never passes through this process. It rechecks the key command,
 * because a build can run after the first check.
 * @param {ConnectOptions} options
 */
export const storeKey = async (options) => {
  assertKeyCommand(options.configuration.keyCommand);
  const key = spawn(options.configuration.keyCommand, [], {
    env: inheritedEnvironment(process.env),
    stdio: ["ignore", "pipe", "ignore"],
    timeout: commandTimeoutMilliseconds,
  });
  const login = spawnLogin({ ...options, input: key.stdout });
  key.stdout.destroy();
  const keyExit = once(key, "exit").catch(unstartable);
  const [[keyStatus, keySignal], [loginStatus], output, errors, keyFirst] =
    await Promise.all([
      keyExit,
      once(login, "exit").catch(unstartable),
      text(login.stdout),
      text(login.stderr),
      keyEndedFirst(keyExit, login),
    ]);
  const value = parseJson(loginStatus === 0 ? output : errors);
  const reason = keyFailure({
    keySignal,
    keyStatus,
    login: failure({ status: loginStatus ?? 1, value }),
    loginFirst: !keyFirst,
    loginStatus,
  });
  if (reason !== undefined) throw new Error(`login gateway failed: ${reason}`);
  return String(pick(value, "result", "result", "keyCustody") ?? "unavailable");
};

/** Whether the Node may run the executable. @param {Cli} cli @param {LabNode} node @param {string} integration */
export const integrationApproved = (cli, node, integration) =>
  pick(
    cli(node, ["integration", "status", integration]).value,
    "result",
    "result",
    "items",
    "0",
    "authorizationAvailable",
  ) === true;

/** Approves an executable; a refusal reports `blocked` with the Node's reason. @param {Cli} cli @param {LabNode} node @param {string} integration */
export const approveIntegration = (cli, node, integration) => {
  if (integrationApproved(cli, node, integration)) return "kept";
  const plan = cli(node, ["integration", "plan", integration]);
  const planId = pick(plan.value, "result", "result", "plan", "planId");
  if (typeof planId !== "string") return `blocked, plan ${refusal(plan)}`;
  const applied = cli(node, [
    "integration",
    "apply",
    integration,
    "--plan",
    planId,
  ]);
  return applied.status === 0
    ? "approved"
    : `blocked, apply ${refusal(applied)}`;
};

/** Adds the gateway and approves both executables. @param {ConnectOptions} options @returns {Promise<ConnectResult>} */
export const connectNode = async (options) => {
  const key = await storeKey(options);
  const cli = bindCli(options);
  return {
    claude: approveIntegration(cli, options.node, "claude-code"),
    codex: approveIntegration(cli, options.node, "codex"),
    key,
  };
};
