import { isDeepStrictEqual } from "node:util";

import type { Options, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import type { McpServerSpec } from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { selectedMcpServers } from "../../../mcp-servers/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { ExecutorSessionActivationInput } from "../../conversation/index.js";
import {
  WORKER_MCP_SERVER,
  type WorkerMcpLaunch,
} from "../../worker-mcp/index.js";

/**
 * Claude's own permission rules for a coding worker: its file tools never
 * read the Node's private files nor edit anything under `/sys`.
 */
export const claudeDenialRules = (
  readDenials: readonly string[],
): readonly string[] => [
  ...readDenials.flatMap((path) => [`Read(/${path})`, `Read(/${path}/**)`]),
  "Edit(//sys/**)",
];

/** Maia's worker server, then the registered servers the Session selected. */
export const workerMcpServers = (
  launch: undefined | WorkerMcpLaunch,
  selected?: readonly McpServerSpec[],
): NonNullable<Options["mcpServers"]> => ({
  ...(launch === undefined
    ? {}
    : {
        [WORKER_MCP_SERVER]: {
          args: [...launch.args],
          command: launch.command,
        },
      }),
  ...selectedMcpServers(selected),
});

export const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

/**
 * Every flag the Agent SDK writes for a Maia worker, and how it takes its
 * value: none, the next argument, or after `=` in the same argument.
 */
type FlagGrammar = ReadonlyMap<string, "inline" | "next" | "none">;

const SDK_FLAGS: FlagGrammar = new Map([
  ["--allowedTools", "next"],
  ["--disallowedTools", "next"],
  ["--effort", "next"],
  ["--include-partial-messages", "none"],
  ["--input-format", "next"],
  ["--mcp-config", "next"],
  ["--model", "next"],
  ["--output-format", "next"],
  ["--permission-mode", "next"],
  ["--permission-prompt-tool", "next"],
  ["--plugin-dir-no-mcp", "next"],
  ["--replay-user-messages", "none"],
  ["--resume", "inline"],
  ["--session-id", "inline"],
  ["--setting-sources", "inline"],
  ["--settings", "next"],
  ["--strict-mcp-config", "none"],
  ["--tools", "next"],
  ["--verbose", "none"],
]);

export type SdkFlag = { readonly name: string; readonly value?: string };

/**
 * The flags of a command line read as Claude reads them, by the SDK's
 * grammar; none when an argument falls outside it: an unknown flag, `--`,
 * a positional argument or a flag without its value.
 */
export const sdkFlags = (
  arguments_: readonly string[],
  grammar: FlagGrammar = SDK_FLAGS,
  read: readonly SdkFlag[] = [],
): readonly SdkFlag[] | undefined => {
  const [argument, ...rest] = arguments_;
  if (argument === undefined) return read;
  const at = argument.indexOf("=");
  const name = at < 0 ? argument : argument.slice(0, at);
  const form = grammar.get(name);
  if (form === "inline")
    return at < 0
      ? undefined
      : sdkFlags(rest, grammar, [
          ...read,
          { name, value: argument.slice(at + 1) },
        ]);
  if (form === undefined || at >= 0) return undefined;
  if (form === "none") return sdkFlags(rest, grammar, [...read, { name }]);
  const [value, ...after] = rest;
  return value === undefined
    ? undefined
    : sdkFlags(after, grammar, [...read, { name, value }]);
};

/** Whether any flag name appears twice: the SDK writes each at most once. */
const hasRepeatedFlag = (flags: readonly SdkFlag[]): boolean =>
  new Set(flags.map((flag) => flag.name)).size !== flags.length;

const valuesOf = (flags: readonly SdkFlag[], name: string) =>
  flags.flatMap((flag) => (flag.name === name ? [flag.value] : []));

/** The exact generated MCP config, once, with strict loading; none without one. */
const workerMcpRefusal = (
  flags: readonly SdkFlag[],
  expected: Pick<ExpectedClaudeSpawn, "mcpServers" | "workerMcp">,
): NodeRuntimeError | undefined => {
  const configs = valuesOf(flags, "--mcp-config");
  const servers = workerMcpServers(expected.workerMcp, expected.mcpServers);
  if (Object.keys(servers).length === 0)
    return configs.length === 0
      ? undefined
      : refused("The Agent SDK asked for a flag outside the worker profile.");
  const planned = JSON.stringify({ mcpServers: servers });
  return configs.length === 1 &&
    configs[0] === planned &&
    valuesOf(flags, "--strict-mcp-config").length > 0
    ? undefined
    : refused("The Agent SDK changed the worker MCP configuration.");
};

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

/** Whether settings text holds the planned settings, with no field added or changed at any depth. */
const sameSettings = (value: string | undefined, planned: string): boolean => {
  const want = decodeJson(planned);
  const given = decodeJson(value);
  return (
    Option.isSome(want) &&
    Option.isSome(given) &&
    isDeepStrictEqual(given.value, want.value)
  );
};

/** Whether a settings value equals the planned sandbox. */
const plannedSettings = (
  value: string | undefined,
  sandbox: Options["sandbox"],
): boolean =>
  sandbox !== undefined && sameSettings(value, JSON.stringify({ sandbox }));

/** The settings file Maia wrote for a worker on a `cli-config` account. */
export type ClaudeSettingsFile = {
  readonly path: string;
  /** What Maia wrote: the endpoint, its helper and a coding worker's sandbox. */
  readonly planned: string;
  /** What the file holds when the SDK asks to spawn; none when Maia cannot read it. */
  readonly written?: string;
};

/** What Maia planned for the Claude process. */
type ExpectedClaudeSpawn = {
  /** A coding worker's tree runs Claude's sandbox in Landlock's place. */
  readonly access: ExecutorSessionActivationInput["access"];
  readonly executable: string;
  /** The registered MCP servers the Session selected, beside Maia's worker server. */
  readonly mcpServers?: readonly McpServerSpec[];
  /** Maia's worker Skill plugin, admitted without MCP discovery. */
  readonly pluginDirectory?: string;
  /** A coding worker with questions on carries the permission callback. */
  readonly questions?: boolean;
  /** The Node's read denials, as named and where they lie. */
  readonly readDenials: readonly string[];
  /** The sandbox Maia planned for a coding worker. */
  readonly sandbox?: Options["sandbox"];
  /** The runtime identity Claude opens: a resumed thread or a new Session id. */
  readonly session: { readonly id: string; readonly resumed: boolean };
  /** The settings file Maia wrote for a worker on a `cli-config` account, sandbox included. */
  readonly settingsFile?: ClaudeSettingsFile;
  readonly workerMcp?: WorkerMcpLaunch;
  readonly workingDirectory: string;
};

/**
 * The settings a worker carries: Maia's own file on a `cli-config` account,
 * else a coding worker's planned sandbox and a reading worker's none.
 */
const settingsHold = (
  settings: readonly (string | undefined)[],
  expected: ExpectedClaudeSpawn,
): boolean => {
  const file = expected.settingsFile;
  if (file !== undefined)
    return settings.length === 1 && settings[0] === file.path;
  return expected.access === "write"
    ? settings.length === 1 && plannedSettings(settings[0], expected.sandbox)
    : settings.length === 0;
};

/**
 * Every worker loads no settings source. A coding worker's tree runs
 * without Landlock's filesystem rules, so its command line must carry what
 * replaces them, each once and as planned: the sandbox settings and
 * the denial rules. A reading worker's carries neither. On a `cli-config`
 * account the settings are the one file Maia wrote, which holds the sandbox.
 */
const settingsRefusal = (
  flags: readonly SdkFlag[],
  expected: ExpectedClaudeSpawn,
): NodeRuntimeError | undefined => {
  const file = expected.settingsFile;
  if (file !== undefined && !sameSettings(file.written, file.planned))
    return refused(
      "The settings file Maia wrote for a Claude Code worker changed, or could not be read back, before Claude started.",
    );
  const denials = valuesOf(flags, "--disallowedTools");
  const sources = valuesOf(flags, "--setting-sources");
  const denialsHold =
    expected.access === "write"
      ? denials.length === 1 &&
        denials[0] === claudeDenialRules(expected.readDenials).join(",")
      : denials.length === 0;
  const holds =
    settingsHold(valuesOf(flags, "--settings"), expected) && denialsHold;
  return holds && sources.length === 1 && sources[0] === ""
    ? undefined
    : refused(
        "The Agent SDK changed the settings or denial rules of a Claude Code worker.",
      );
};

/** The permission mode and the runtime identity, each once and as planned; a repeat or a swap would reopen another thread or loosen the mode. */
const identityRefusal = (
  flags: readonly SdkFlag[],
  expected: ExpectedClaudeSpawn,
): NodeRuntimeError | undefined => {
  const modes = valuesOf(flags, "--permission-mode");
  const opened = valuesOf(
    flags,
    expected.session.resumed ? "--resume" : "--session-id",
  );
  const other = valuesOf(
    flags,
    expected.session.resumed ? "--session-id" : "--resume",
  );
  const prompts = valuesOf(flags, "--permission-prompt-tool");
  const promptHolds =
    expected.questions === true
      ? prompts.length === 1 && prompts[0] === "stdio"
      : prompts.length === 0;
  return modes.length === 1 &&
    modes[0] === "dontAsk" &&
    promptHolds &&
    opened.length === 1 &&
    opened[0] === expected.session.id &&
    other.length === 0
    ? undefined
    : refused(
        "The Agent SDK changed the permission mode or the Session identity of a Claude Code worker.",
      );
};

/**
 * Checks what the SDK asked to launch before the manager starts anything:
 * the approved executable in the worktree, and a command line in the SDK's
 * grammar that carries Maia's profile and nothing else.
 */
export const requireExpectedClaudeSpawn = (
  request: SpawnOptions | undefined,
  expected: ExpectedClaudeSpawn,
): NodeRuntimeError | SpawnOptions => {
  if (request === undefined)
    return refused("The Agent SDK did not request a Claude process.");
  if (request.command !== expected.executable)
    return refused("The Agent SDK asked for a different Claude executable.");
  if (request.cwd !== expected.workingDirectory)
    return refused("The Agent SDK asked for a different working directory.");
  const flags = sdkFlags(request.args);
  if (
    flags === undefined ||
    hasRepeatedFlag(flags) ||
    valuesOf(flags, "--plugin-dir-no-mcp").some(
      (directory) => directory !== expected.pluginDirectory,
    )
  )
    return refused(
      "The Agent SDK asked for a flag outside the worker profile.",
    );
  return (
    workerMcpRefusal(flags, expected) ??
    settingsRefusal(flags, expected) ??
    identityRefusal(flags, expected) ??
    request
  );
};
