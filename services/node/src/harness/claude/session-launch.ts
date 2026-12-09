import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type {
  CanUseTool,
  HookCallback,
  Options,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import {
  APPROVAL_TTL_MILLISECONDS,
  type Connection,
  type McpServerSpec,
  SESSION_EFFORT_LEVELS,
  SESSION_PERMISSION_MODES,
} from "@maiaos/protocol";
import {
  Effect,
  type FileSystem,
  Option,
  type PlatformError,
  Schema,
} from "effect";

import { mcpServerKey, selectedMcpServers } from "../../mcp-servers/index.js";
import { leasedPortsEnvironment } from "../../port-lease/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type ProcessResourceLaunchRequest,
  type ProcessResourceOwner,
  processResourcePolicy,
} from "../../runtime/process/resource/contract/index.js";
import {
  sandboxSocketBytes,
  sessionTemporaryDirectory,
  sessionTemporaryRoot,
  UNIX_SOCKET_PATH_BYTES,
} from "../../runtime/session-temporary/index.js";
import {
  readSessionSkillFiles,
  type SessionSkill,
} from "../../skills-sync/index.js";
import {
  MAIA_WORKER_SKILL,
  workerSkillInjected,
} from "../../worker-skill/index.js";
import type {
  ActivationPreparation,
  ExecutorEffort,
  ExecutorSelection,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";
import {
  claudeGatewayEnvironment,
  type GatewayLaunch,
} from "../gateway/index.js";
import { executorSessionMemoryBytes } from "../host-authority/index.js";
import {
  WORKER_MCP_SERVER,
  WORKER_MCP_TOOLS,
  type WorkerMcpLaunch,
} from "../worker-mcp/index.js";

import { TOOL_SEARCH, toolsFor } from "./policy.js";
import { PROC_ENVIRON_ALLOWS } from "./sandbox/index.js";
import { sdkNull } from "./sdk-values.js";
import { ASK_USER_QUESTION_TOOL } from "./turns.js";

const inheritedKeys = ["HOME", "LANG", "LC_ALL", "PATH", "USER"] as const;

/** Variables the SDK itself adds to identify an SDK-driven Claude process. */
export const sdkKeys: ReadonlySet<string> = new Set([
  "CLAUDE_AGENT_SDK_CLIENT_APP",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SDK_READS_SESSION_STATE",
]);

/** The Session's own temporary folder, beside the profile's runtime directory. */
export const claudeSessionTemporaryDirectory = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "runtimeDirectory" | "sessionId"
  >,
): string => sessionTemporaryDirectory(activation);

/**
 * Refuses a coding Session on Linux whose sandbox sockets would not fit a
 * Unix socket path; Claude itself would report a Bash failure later.
 */
export const requireSandboxSocketRoom = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "access" | "runtimeDirectory" | "sessionId"
  >,
  platform: NodeJS.Platform,
): Effect.Effect<void, NodeRuntimeError> => {
  if (activation.access !== "write" || platform !== "linux") return Effect.void;
  const bytes = sandboxSocketBytes(activation);
  return bytes <= UNIX_SOCKET_PATH_BYTES
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `A coding Claude Code Session's sandbox sockets would need a ${String(bytes)}-byte path, over the ${String(UNIX_SOCKET_PATH_BYTES)}-byte Unix limit. Give the Node a shorter runtime folder, for example a shorter XDG_RUNTIME_DIR.`,
        ),
      );
};

/**
 * Whether Claude reopens a recorded conversation. A resume that no turn ever
 * reached has none on disk, so Claude opens a new one under the same id.
 */
export const reopensConversation = ({
  request,
}: Pick<ExecutorSessionActivationInput, "request">): boolean =>
  request.kind === "resume" && request.empty !== true;

/** A gateway Session keeps Claude's state in its own Maia-managed root. */
export const claudeSessionConfigDirectory = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "nodePrivateRoot" | "sessionId"
  >,
): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    "claude",
    activation.sessionId,
    "config",
  );

/**
 * A worker's settings file on a `cli-config` account, beside the gateway's
 * config folder in the Node's private state: mode 0600, removed when the
 * Session ends. The coding sandbox denies the whole private root, and a
 * reading worker's file tools stay in its worktree.
 */
export const claudeSessionSettingsFile = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "nodePrivateRoot" | "sessionId"
  >,
): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    "claude",
    activation.sessionId,
    "settings.json",
  );

const accountEntries = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly connection: Connection;
  readonly gateway?: GatewayLaunch;
}) => {
  if (input.gateway !== undefined)
    return [
      ["CLAUDE_CONFIG_DIR", claudeSessionConfigDirectory(input.activation)],
      ...claudeGatewayEnvironment(input.gateway),
    ] as const;
  return input.connection.configRoot.kind === "maia-managed"
    ? [["CLAUDE_CONFIG_DIR", input.connection.configRoot.path] as const]
    : [];
};

/**
 * Environment the SDK passes on to Claude: explicit account root, private
 * temp, no ambient API key, no auto-update inside a worker. A gateway
 * Session adds its base URL, token and model, and nothing else.
 */
export const claudeSessionEnvironment = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly clientApp: string;
  readonly connection: Connection;
  readonly gateway?: GatewayLaunch;
  /** Ports the Session already leases, announced as `MAIA_PORTS`. */
  readonly leasedPorts?: readonly number[];
}): Record<string, string> =>
  Object.fromEntries([
    ...Object.entries(leasedPortsEnvironment(input.leasedPorts ?? [])),
    ...inheritedKeys.flatMap((key) => {
      const value = input.base[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
    ["CLAUDE_AGENT_SDK_CLIENT_APP", input.clientApp],
    ["DISABLE_AUTOUPDATER", "1"],
    ["TMPDIR", claudeSessionTemporaryDirectory(input.activation)],
    ...accountEntries(input),
  ]);

/**
 * Where people and mounted volumes keep their files: denied whatever `HOME`
 * says, so a worker never reads another checkout or account root there.
 */
const USER_ROOTS = ["/Users", "/home", "/root", "/Volumes", "/mnt", "/media"];

/**
 * What a coding worker's Bash never reads: the user's roots, the Node's state,
 * every Session's temporary folder (its own is re-allowed), the Node's read
 * denials and the folders around its worktree.
 */
const sandboxReadDenials = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly home?: string;
  readonly readDenials?: readonly string[];
  readonly temporaryRoots?: readonly string[];
}): string[] => [
  ...new Set([
    ...(input.home === undefined ? [] : [input.home]),
    ...USER_ROOTS,
    input.activation.nodePrivateRoot,
    sessionTemporaryRoot(input.activation.runtimeDirectory),
    ...(input.temporaryRoots ?? []),
    ...(input.readDenials ?? []),
    dirname(input.activation.workingDirectory),
    dirname(dirname(input.activation.workingDirectory)),
  ]),
];

/** The endpoint variables a coding worker's Bash never sees. */
const SANDBOX_DENIED_VARIABLES = [
  { mode: "deny", name: "ANTHROPIC_AUTH_TOKEN" },
  { mode: "deny", name: "ANTHROPIC_BASE_URL" },
] as const;

/**
 * The Bash sandbox of a coding worker: commands write to the worktree and the
 * Session's private temp and nowhere else, cannot read or write the Node's
 * private files even inside the worktree, cannot read the user's home, the
 * Node's state (other accounts' roots), sibling Sessions' temporary folders
 * or sibling worktrees, never see a
 * gateway's bearer token (`ANTHROPIC_AUTH_TOKEN`) or the endpoint's base URL
 * (`ANTHROPIC_BASE_URL`), reach no network, and can
 * never run outside the sandbox. Claude's own tools stay under the
 * PreToolUse guard instead.
 */
type WorkerSandboxInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly home?: string;
  /** Re-allow the per-process environment files (see `PROC_ENVIRON_ALLOWS`) and pin Claude's own procfs. */
  readonly procEnvironMitigation?: boolean;
  readonly readDenials?: readonly string[];
  /** The root of every Session's temporary folder, as named and where it lies. */
  readonly temporaryRoots?: readonly string[];
};

/** Where a coding worker's commands read and write; the Node's private files stay denied both ways. */
const workerFilesystem = (input: WorkerSandboxInput) => {
  const worktree = input.activation.workingDirectory;
  const temporary = claudeSessionTemporaryDirectory(input.activation);
  return {
    allowRead: [
      worktree,
      temporary,
      ...(input.procEnvironMitigation === true ? PROC_ENVIRON_ALLOWS : []),
    ],
    allowWrite: [worktree, temporary],
    denyRead: sandboxReadDenials(input),
    ...(input.readDenials === undefined
      ? {}
      : { denyWrite: [...input.readDenials] }),
  };
};

export const claudeWorkerSandbox = (
  input: WorkerSandboxInput,
): NonNullable<Options["sandbox"]> => ({
  allowUnsandboxedCommands: false,
  autoAllowBashIfSandboxed: true,
  credentials: { envVars: [...SANDBOX_DENIED_VARIABLES] },
  ...(input.procEnvironMitigation === true
    ? { enableWeakerNestedSandbox: false }
    : {}),
  enabled: true,
  failIfUnavailable: true,
  filesystem: workerFilesystem(input),
  network: { allowedDomains: [] },
});

/**
 * Claude's own permission rules for a coding worker: its file tools never
 * read the Node's private files nor edit anything under `/sys`.
 */
const claudeDenialRules = (
  readDenials: readonly string[],
): readonly string[] => [
  ...readDenials.flatMap((path) => [`Read(/${path})`, `Read(/${path}/**)`]),
  "Edit(//sys/**)",
];

type SandboxInput = Pick<
  ClaudeSessionOptionsInput,
  | "activation"
  | "environment"
  | "procEnvironMitigation"
  | "readDenials"
  | "temporaryRoots"
>;

/** A coding worker's Bash runs in its sandbox; a reading worker has no Bash. */
const sandboxFor = (input: SandboxInput): Pick<Options, "sandbox"> => {
  if (input.activation.access !== "write") return {};
  const home = input.environment.HOME;
  return {
    sandbox: claudeWorkerSandbox({
      activation: input.activation,
      ...(home === undefined ? {} : { home }),
      ...(input.procEnvironMitigation === true
        ? { procEnvironMitigation: true }
        : {}),
      ...(input.readDenials === undefined
        ? {}
        : { readDenials: input.readDenials }),
      ...(input.temporaryRoots === undefined
        ? {}
        : { temporaryRoots: input.temporaryRoots }),
    }),
  };
};

/** The endpoint a worker on a `cli-config` account takes from the user's Claude settings. */
export type ClaudeWorkerEndpoint = {
  readonly apiKeyHelper: string;
  readonly baseUrl: string;
};

/**
 * The settings file of a worker on a `cli-config` account: the CLI's base
 * URL and key helper, and a coding worker's sandbox. The Agent SDK takes a
 * settings file or an inline sandbox, never both, so the sandbox moves into
 * the file. Maia copies no hook, permission, MCP server or other `env` entry.
 */
export const claudeEndpointSettings = (
  input: SandboxInput & { readonly endpoint: ClaudeWorkerEndpoint },
): string =>
  JSON.stringify({
    apiKeyHelper: input.endpoint.apiKeyHelper,
    env: { ["ANTHROPIC_BASE_URL"]: input.endpoint.baseUrl },
    ...sandboxFor(input),
  });

/** A worker's settings: Maia's file on a `cli-config` account, else its inline sandbox, if any. */
const settingsFor = (
  input: SandboxInput & Pick<ClaudeSessionOptionsInput, "settingsFile">,
): Pick<Options, "sandbox" | "settings"> =>
  input.settingsFile === undefined
    ? sandboxFor(input)
    : { settings: input.settingsFile };

/**
 * The guard waits for a person at most for an approval's lifetime, then
 * denies; the hook's own deadline stays beyond that, so Claude never treats
 * a waiting guard as a failed hook.
 */
const GUARD_TIMEOUT_SECONDS = APPROVAL_TTL_MILLISECONDS / 1000 + 60;

/**
 * A coding worker with a person to answer also gets AskUserQuestion, and
 * the Skill tool when Maia injected its worker Skill plugin. A worker with
 * Maia's MCP server gets tool search: mid-turn, Claude shows the tools a
 * changed list adds as deferred ones, and fetching them lets the turn that
 * loads a group call its tools.
 */
const workerTools = (input: {
  readonly activation: Pick<ExecutorSessionActivationInput, "access">;
  readonly questions?: boolean;
  readonly workerMcp?: WorkerMcpLaunch;
  readonly workerPlugin?: ClaudeWorkerPlugin;
}): string[] => [
  ...toolsFor(input.activation.access),
  ...(input.questions === true && input.activation.access === "write"
    ? [ASK_USER_QUESTION_TOOL]
    : []),
  ...(input.workerPlugin === undefined ? [] : ["Skill"]),
  ...(input.workerMcp === undefined ? [] : [TOOL_SEARCH]),
];

/** The worker Skill plugin and the Skills it carries, when Maia injected them. */
const workerSkillOptions = (
  plugin: ClaudeWorkerPlugin | undefined,
): Pick<Options, "plugins" | "skills"> =>
  plugin === undefined
    ? {}
    : {
        plugins: [
          { path: plugin.directory, skipMcpDiscovery: true, type: "local" },
        ],
        skills: [...plugin.skills],
      };

/** Maia's worker server, then the registered servers the Session selected. */
const workerMcpServers = (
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

const workerMcpOptions = (input: {
  readonly activation: Pick<ExecutorSessionActivationInput, "access"> & {
    readonly executor?: Pick<ExecutorSelection, "mcpServers">;
  };
  readonly questions?: boolean;
  readonly workerMcp?: WorkerMcpLaunch;
  readonly workerPlugin?: ClaudeWorkerPlugin;
}): Pick<Options, "allowedTools" | "mcpServers" | "strictMcpConfig"> => {
  const selected = input.activation.executor?.mcpServers ?? [];
  return {
    allowedTools: [
      ...workerTools(input),
      ...(input.workerMcp === undefined
        ? []
        : WORKER_MCP_TOOLS.map((name) => `mcp__${WORKER_MCP_SERVER}__${name}`)),
      ...selected.map(({ name }) => `mcp__${mcpServerKey(name)}`),
    ],
    mcpServers: workerMcpServers(input.workerMcp, selected),
    strictMcpConfig: true,
  };
};

/** The level Claude Code's `--effort` defines, or none: the Node never maps one level to another. */
export const claudeEffort = (effort: ExecutorEffort | undefined) =>
  SESSION_EFFORT_LEVELS["claude-code"].find((level) => level === effort);

/**
 * The Session's system prompt. The Agent's instruction replaces the engine's
 * default prompt, and the instructions (the Project's, then the
 * repository's own files) go ahead of it. Without an Agent instruction the
 * default stays, and the engine's own append form carries them after it.
 */
const systemPromptOf = (
  instructions: string | undefined,
  agentInstruction: string | undefined,
): Options["systemPrompt"] => {
  if (agentInstruction === undefined)
    return instructions === undefined
      ? undefined
      : { append: instructions, preset: "claude_code", type: "preset" };
  return instructions === undefined
    ? agentInstruction
    : `${instructions}\n\n${agentInstruction}`;
};

/** The Project's instructions, then the repository's own; none when neither is there. */
const instructionsOf = (
  ...parts: readonly (string | undefined)[]
): string | undefined => {
  const present = parts.filter((part) => part !== undefined);
  return present.length === 0 ? undefined : present.join("\n\n");
};

/**
 * The Session's model (`--model`), effort and system prompt. A gateway
 * Session names its model in `ANTHROPIC_MODEL` instead. A Session with no
 * Agent instruction, Project instructions or repository instructions keeps
 * the SDK default.
 */
export const executorOptions = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "executor" | "projectInstructions"
  >,
  {
    gateway,
    repositoryInstructions,
  }: {
    readonly gateway?: GatewayLaunch | undefined;
    readonly repositoryInstructions?: string | undefined;
  } = {},
): Pick<Options, "effort" | "model" | "systemPrompt"> => {
  const { executor, projectInstructions } = activation;
  const level = claudeEffort(executor.effort);
  const systemPrompt = systemPromptOf(
    instructionsOf(projectInstructions, repositoryInstructions),
    executor.instruction,
  );
  return {
    ...(gateway === undefined && executor.model !== undefined
      ? { model: executor.model }
      : {}),
    ...(level === undefined ? {} : { effort: level }),
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
  };
};

/**
 * What Maia reads from Claude's stream: partial messages for the item stream,
 * and Claude's echo of each user message it takes into a loop. The SDK has no
 * typed option for the echo, so the flag goes through `extraArgs`. Maia counts
 * the echoes to know that a steered message landed before a result settles
 * its turn.
 */
const streamOptions: Pick<Options, "extraArgs" | "includePartialMessages"> = {
  extraArgs: { ["replay-user-messages"]: sdkNull },
  includePartialMessages: true,
};

/**
 * Maia's Claude worker profiles: no filesystem settings or external MCP. A
 * reading worker gets Read, Grep and Glob; a coding worker also gets the
 * editors and Bash in its sandbox, and the Skill tool for the Skills of
 * Maia's worker plugin when it has one. The PreToolUse guard confines each
 * call to the worktree.
 */
type ClaudeSessionOptionsInput = {
  readonly activation: ExecutorSessionActivationInput;
  /**
   * With questions on, Claude enables AskUserQuestion when a permission
   * callback exists. The callback refuses every tool: the guard decides.
   */
  readonly canUseTool?: CanUseTool;
  readonly environment: Record<string, string>;
  readonly executable: string;
  /** A gateway Session's launch, which carries its model itself. */
  readonly gateway?: GatewayLaunch;
  readonly guard: HookCallback;
  /** Whether the coding sandbox re-allows the per-process environment files; see `procEnvironMitigation`. */
  readonly procEnvironMitigation?: boolean;
  /** A coding worker with a person to answer also gets AskUserQuestion. */
  readonly questions?: boolean;
  /** The Node's read denials, as named and where they lie. */
  readonly readDenials?: readonly string[];
  /** The repository's own instruction files, read by the Node; Claude loads no project settings. */
  readonly repositoryInstructions?: string;
  readonly sessionUuid: string;
  /** The file `claudeEndpointSettings` filled, for a worker on a `cli-config` account. */
  readonly settingsFile?: string;
  readonly spawn: NonNullable<Options["spawnClaudeCodeProcess"]>;
  /** The root of every Session's temporary folder, as named and where it lies, which a coding worker's Bash never reads. */
  readonly temporaryRoots?: readonly string[];
  readonly workerMcp?: WorkerMcpLaunch;
  /** Maia's worker Skill plugin folder and the Skills it carries. */
  readonly workerPlugin?: ClaudeWorkerPlugin;
};

/** Where Claude starts: the Session's start directory, else its root. */
export const launchDirectory = (
  activation: ExecutorSessionActivationInput,
): string => activation.startDirectory?.path ?? activation.workingDirectory;

export const claudeSessionOptions = (
  input: ClaudeSessionOptionsInput,
): Options => ({
  ...workerMcpOptions(input),
  ...(input.questions === true &&
  input.activation.access === "write" &&
  input.canUseTool !== undefined
    ? { canUseTool: input.canUseTool }
    : {}),
  cwd: launchDirectory(input.activation),
  ...executorOptions(input.activation, input),
  env: input.environment,
  hooks: Object.fromEntries([
    ["PreToolUse", [{ hooks: [input.guard], timeout: GUARD_TIMEOUT_SECONDS }]],
  ]),
  ...streamOptions,
  pathToClaudeCodeExecutable: input.executable,
  permissionMode: "dontAsk",
  ...settingsFor(input),
  ...(input.activation.access === "write"
    ? { disallowedTools: [...claudeDenialRules(input.readDenials ?? [])] }
    : {}),
  settingSources: [],
  ...workerSkillOptions(input.workerPlugin),
  spawnClaudeCodeProcess: input.spawn,
  tools: workerTools(input),
  ...(reopensConversation(input.activation)
    ? { resume: input.sessionUuid }
    : { sessionId: input.sessionUuid }),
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

/** Keeps the variables Maia set and the SDK's own markers; drops the rest. */
export const claudeLaunchEnvironment = (
  requested: Readonly<Record<string, string | undefined>>,
  planned: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv => ({
  ...planned,
  ...Object.fromEntries(
    Object.entries(requested).flatMap(([key, value]) =>
      sdkKeys.has(key) && value !== undefined ? [[key, value]] : [],
    ),
  ),
});

/**
 * Session-lifetime bounds, matching the cooperative Codex executor tier; the
 * memory cap follows the Session's authority.
 */
const claudeSessionResourceLimits = {
  maximumCpuTimeMilliseconds: 12 * 60 * 60 * 1000,
  maximumProcessCount: 128,
  maximumWallTimeMilliseconds: 24 * 60 * 60 * 1000,
} as const;

/**
 * The Darwin process host caps pending output at 256 KiB for cooperative
 * tiers and refuses larger launches as `path_invalid`, like Codex's.
 */
const claudeStreamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
} as const;

export type ClaudeSessionOwner = ProcessResourceOwner & {
  readonly commandId: string;
  readonly kind: "claude-code-session";
  readonly sessionId: string;
  readonly workspaceId: string;
};

/**
 * A reading Session's tree carries the read denials to the Linux helper. A
 * coding Session's asks for its `vendor-sandbox` filesystem mode instead:
 * Claude's own sandbox and rules hold the denials, and
 * `requireExpectedClaudeSpawn` has refused a command line without them. A
 * host-authority Session asks for the same mode and carries no denials, so
 * the helper applies no Landlock filesystem rule and keeps the cgroup,
 * limits, seccomp and scoping.
 */
const treeFilesystem = (
  access: ExecutorSessionActivationInput["access"],
  readDenials: readonly string[] | undefined,
): Pick<ProcessResourceLaunchRequest, "filesystem" | "readDenials"> => {
  if (access === "write") return { filesystem: "vendor-sandbox" };
  return readDenials === undefined || readDenials.length === 0
    ? {}
    : { readDenials };
};

export const claudeSessionLaunchRequest = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly environment: NodeJS.ProcessEnv;
  /** Paths the Session's tree must not read: the runtime directory and auth file. */
  readonly readDenials?: readonly string[];
  readonly spawn: SpawnOptions;
}): ProcessResourceLaunchRequest => ({
  arguments_: input.spawn.args,
  environment: input.environment,
  executable: input.spawn.command,
  limits: {
    ...claudeSessionResourceLimits,
    maximumMemoryBytes: executorSessionMemoryBytes(input.activation),
  },
  owner: {
    commandId: input.activation.commandId,
    kind: "claude-code-session",
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  ...(input.activation.hostAuthority === undefined
    ? treeFilesystem(input.activation.access, input.readDenials)
    : { filesystem: "vendor-sandbox" as const }),
  standardInput: "pipe",
  streamLimits: claudeStreamLimits,
  workingDirectory: launchDirectory(input.activation),
});

/**
 * Claude Code under Maia's worker profile loads no user or project settings,
 * so it reads no `CLAUDE_CONFIG_DIR/skills` or `.claude/skills` folder; a
 * plugin passed at launch is its one Skills source. Maia writes this plugin
 * in the Node's private state and passes it without MCP discovery.
 */
const PLUGIN_NAME = "maia";

/** The plugin-qualified name Claude gives the Skill. */
export const CLAUDE_WORKER_SKILL = `${PLUGIN_NAME}:${MAIA_WORKER_SKILL.name}`;

const manifest = `${JSON.stringify({
  description: "Maia's worker Skills for coding Sessions.",
  name: PLUGIN_NAME,
  version: "0.0.0",
})}\n`;

/** One folder per Skill digest, shared by every Session of this Node. */
export const claudeWorkerPluginDirectory = (nodePrivateRoot: string): string =>
  join(
    nodePrivateRoot,
    "harness",
    "claude",
    "worker-skills",
    MAIA_WORKER_SKILL.digest.slice(0, 32),
  );

const writeIfChanged = (
  files: FileSystem.FileSystem,
  path: string,
  content: string,
) =>
  files.readFileString(path).pipe(
    Effect.catch(() => Effect.succeed("")),
    Effect.flatMap((current) =>
      current === content
        ? Effect.void
        : files.writeFileString(path, content, { mode: 0o600 }),
    ),
  );

const writePlugin = Effect.fn("ClaudeSession.writeWorkerPlugin")(function* (
  files: FileSystem.FileSystem,
  directory: string,
) {
  const skillDirectory = join(directory, "skills", MAIA_WORKER_SKILL.name);
  yield* files.makeDirectory(join(directory, ".claude-plugin"), {
    mode: 0o700,
    recursive: true,
  });
  yield* files.makeDirectory(skillDirectory, { mode: 0o700, recursive: true });
  yield* writeIfChanged(
    files,
    join(directory, ".claude-plugin", "plugin.json"),
    manifest,
  );
  yield* writeIfChanged(
    files,
    join(skillDirectory, "SKILL.md"),
    MAIA_WORKER_SKILL.markdown,
  );
});

/** Maia's worker Skill plugin folder and the Skills Claude names in it. */
export type ClaudeWorkerPlugin = {
  readonly directory: string;
  readonly skills: readonly string[];
};

/**
 * A Session's own plugin folder, when its launch carries synced Skills:
 * written afresh each launch, beside the shared worker Skill folder.
 */
export const claudeSessionPluginDirectory = (
  nodePrivateRoot: string,
  sessionId: string,
): string =>
  join(nodePrivateRoot, "harness", "claude", "session-skills", sessionId);

/** Writes one file of the plugin, its folders first. */
const writePluginFile = (
  files: FileSystem.FileSystem,
  path: string,
  bytes: Uint8Array,
) =>
  files
    .makeDirectory(dirname(path), { mode: 0o700, recursive: true })
    .pipe(Effect.andThen(files.writeFile(path, bytes, { mode: 0o600 })));

/** The plugin's files: its manifest, the worker Skill when given, and each synced Skill's files. */
const sessionPluginFiles = (
  files: FileSystem.FileSystem,
  worker: boolean,
  synced: readonly SessionSkill[],
) =>
  Effect.forEach(synced, (skill) =>
    readSessionSkillFiles(files, skill).pipe(
      Effect.map((read) =>
        read.map((file) => ({
          bytes: file.bytes,
          path: join("skills", skill.name, file.path),
        })),
      ),
    ),
  ).pipe(
    Effect.map((skills) => [
      { bytes: encode(manifest), path: join(".claude-plugin", "plugin.json") },
      ...(worker
        ? [
            {
              bytes: encode(MAIA_WORKER_SKILL.markdown),
              path: join("skills", MAIA_WORKER_SKILL.name, "SKILL.md"),
            },
          ]
        : []),
      ...skills.flat(),
    ]),
  );

const encode = (text: string) => new TextEncoder().encode(text);

/** Writes the Session's plugin folder afresh; nothing of an earlier launch stays. */
const writeSessionPlugin = Effect.fn("ClaudeSession.writeSessionPlugin")(
  function* (
    files: FileSystem.FileSystem,
    directory: string,
    content: {
      readonly synced: readonly SessionSkill[];
      readonly worker: boolean;
    },
  ) {
    const planned = yield* sessionPluginFiles(
      files,
      content.worker,
      content.synced,
    );
    yield* files.remove(directory, { force: true, recursive: true });
    yield* Effect.forEach(
      planned,
      (file) => writePluginFile(files, join(directory, file.path), file.bytes),
      { discard: true },
    );
  },
);

/** The shared worker Skill folder, or none; the Session's own folder goes. */
const sharedWorkerPlugin = (
  files: FileSystem.FileSystem,
  directories: { readonly nodePrivateRoot: string; readonly own: string },
  worker: boolean,
) => {
  const shared = claudeWorkerPluginDirectory(directories.nodePrivateRoot);
  return files
    .remove(directories.own, { force: true, recursive: true })
    .pipe(
      Effect.andThen(worker ? writePlugin(files, shared) : Effect.void),
      Effect.as(
        worker
          ? { directory: shared, skills: [CLAUDE_WORKER_SKILL] }
          : undefined,
      ),
    );
};

const pluginUnwritten = () =>
  makeNodeRuntimeError(
    "storage_failed",
    "The Claude worker Skill plugin could not be written.",
  );

/** The Session's own plugin and the Skills Claude names in it. */
const sessionPlugin = (
  files: FileSystem.FileSystem,
  directory: string,
  content: {
    readonly synced: readonly SessionSkill[];
    readonly worker: boolean;
  },
) =>
  writeSessionPlugin(files, directory, content).pipe(
    Effect.as({
      directory,
      skills: [
        ...(content.worker ? [CLAUDE_WORKER_SKILL] : []),
        ...content.synced.map((skill) => `${PLUGIN_NAME}:${skill.name}`),
      ],
    }),
  );

/**
 * The plugin carrying the `maia-worker` Skill when this launch's
 * preparation injected that exact Skill, and the synced Skills it gives;
 * none when it gives neither. A host-authority Session always gets the
 * worker Skill, since it always gets the worker tools. A launch with synced
 * Skills writes the Session's own plugin folder; one without removes it
 * and uses the shared worker folder.
 */
export const claudeWorkerPlugin = (
  files: FileSystem.FileSystem,
  preparation: ActivationPreparation | undefined,
  launch: {
    readonly host: boolean;
    readonly nodePrivateRoot: string;
    readonly sessionId: string;
  },
): Effect.Effect<ClaudeWorkerPlugin | undefined, NodeRuntimeError> => {
  const worker = launch.host || workerSkillInjected(preparation?.skills ?? []);
  const synced = preparation?.syncedSkills ?? [];
  const own = claudeSessionPluginDirectory(
    launch.nodePrivateRoot,
    launch.sessionId,
  );
  const written: Effect.Effect<
    ClaudeWorkerPlugin | undefined,
    NodeRuntimeError | PlatformError.PlatformError
  > =
    synced.length === 0
      ? sharedWorkerPlugin(
          files,
          { nodePrivateRoot: launch.nodePrivateRoot, own },
          worker,
        )
      : sessionPlugin(files, own, { synced, worker });
  return written.pipe(Effect.mapError(() => pluginUnwritten()));
};

/**
 * A host-authority Claude Session runs as the user: the user's own Claude
 * settings sources and config folder, no Maia sandbox, hook guard or tool
 * allow-list. It gets Maia's worker MCP server beside the user's own, with
 * its own Session credential, and the synced Skills in Maia's plugin beside
 * the user's own Skills. The caller's permission mode is the sole policy
 * Maia passes.
 */
export const claudeHostPermission = (
  permission: string | undefined,
): (typeof SESSION_PERMISSION_MODES)["claude-code"][number] | undefined =>
  SESSION_PERMISSION_MODES["claude-code"].find((mode) => mode === permission);

/** Whether the persisted permission is one Claude Code defines, or none. */
export const hostPermissionValid = (
  activation: ExecutorSessionActivationInput,
): boolean => {
  const permission = activation.hostAuthority?.permission;
  return (
    permission === undefined || claudeHostPermission(permission) !== undefined
  );
};

const HOST_SETTING_SOURCES = ["user", "project", "local"] as const;

/** Maia's worker MCP server as SDK options, beside the user's own servers. */
const hostMcpOptions = (workerMcp: undefined | WorkerMcpLaunch) =>
  workerMcp === undefined ? {} : { mcpServers: workerMcpServers(workerMcp) };

/**
 * Maia's plugin as SDK options, without a Skills filter: the user's own
 * Skills stay listed beside it.
 */
const hostPluginOptions = (plugin: ClaudeWorkerPlugin | undefined) =>
  plugin === undefined
    ? {}
    : {
        plugins: [
          {
            path: plugin.directory,
            skipMcpDiscovery: true,
            type: "local" as const,
          },
        ],
      };

/** The flags the SDK writes for {@link hostPermissionOptions} and the permission callback. */
const hostPermissionFlags = (
  permission: ReturnType<typeof claudeHostPermission>,
): readonly string[] => [
  `--permission-mode ${permission ?? "default"}`,
  "--permission-prompt-tool stdio",
  ...(permission === "bypassPermissions"
    ? ["--allow-dangerously-skip-permissions"]
    : []),
];

/** The flag the SDK writes for {@link hostPluginOptions}. */
const hostPluginFlags = (
  plugin: ClaudeWorkerPlugin | undefined,
): readonly string[] =>
  plugin === undefined ? [] : [`--plugin-dir-no-mcp ${plugin.directory}`];

/** The flag the SDK writes for {@link hostMcpOptions}. */
const hostMcpFlags = (
  workerMcp: undefined | WorkerMcpLaunch,
): readonly string[] =>
  workerMcp === undefined
    ? []
    : [`--mcp-config ${JSON.stringify(hostMcpOptions(workerMcp))}`];

/** The permission mode a host Session asked for, with bypass acknowledged for that mode alone. */
const hostPermissionOptions = (
  permission: ReturnType<typeof claudeHostPermission>,
) => ({
  ...(permission === undefined ? {} : { permissionMode: permission }),
  ...(permission === "bypassPermissions"
    ? { allowDangerouslySkipPermissions: true }
    : {}),
});

type ClaudeHostOptionsInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly canUseTool: CanUseTool;
  readonly environment: Record<string, string>;
  readonly executable: string;
  /** Maia's plugin with the synced Skills, beside the user's own Skills. */
  readonly plugin?: ClaudeWorkerPlugin;
  /** The repository's `AGENTS.md`, which Claude's own project loading skips. */
  readonly repositoryInstructions?: string;
  readonly sessionUuid: string;
  readonly spawn: NonNullable<Options["spawnClaudeCodeProcess"]>;
  /** Maia's worker MCP server, added beside the user's own servers. */
  readonly workerMcp?: WorkerMcpLaunch;
};

export const claudeHostOptions = (input: ClaudeHostOptionsInput): Options => {
  const permission = claudeHostPermission(
    input.activation.hostAuthority?.permission,
  );
  return {
    canUseTool: input.canUseTool,
    cwd: launchDirectory(input.activation),
    ...executorOptions(input.activation, input),
    env: input.environment,
    ...hostMcpOptions(input.workerMcp),
    ...streamOptions,
    pathToClaudeCodeExecutable: input.executable,
    ...hostPermissionOptions(permission),
    ...hostPluginOptions(input.plugin),
    settingSources: [...HOST_SETTING_SOURCES],
    spawnClaudeCodeProcess: input.spawn,
    ...(reopensConversation(input.activation)
      ? { resume: input.sessionUuid }
      : { sessionId: input.sessionUuid }),
  };
};

const HOST_FLAGS = new Map<string, "inline" | "next" | "none">([
  ["--allow-dangerously-skip-permissions", "none"],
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
  ["--verbose", "none"],
]);

/**
 * Every flag the SDK writes for the host options, as `name` or `name value`.
 * Without a permission mode the SDK passes `default` explicitly, as the
 * installed SDK does. The permission callback adds `--permission-prompt-tool
 * stdio`, which answers through Maia's approval path.
 */
const plannedHostFlags = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly plugin?: ClaudeWorkerPlugin;
  readonly sessionUuid: string;
  readonly workerMcp?: WorkerMcpLaunch;
}): readonly string[] => {
  const permission = claudeHostPermission(
    input.activation.hostAuthority?.permission,
  );
  const effort = claudeEffort(input.activation.executor.effort);
  const { model } = input.activation.executor;
  return [
    "--output-format stream-json",
    "--verbose",
    "--input-format stream-json",
    "--include-partial-messages",
    "--replay-user-messages",
    `--setting-sources user,project,local`,
    reopensConversation(input.activation)
      ? `--resume ${input.sessionUuid}`
      : `--session-id ${input.sessionUuid}`,
    ...(model === undefined ? [] : [`--model ${model}`]),
    ...(effort === undefined ? [] : [`--effort ${effort}`]),
    ...hostPermissionFlags(permission),
    ...hostMcpFlags(input.workerMcp),
    ...hostPluginFlags(input.plugin),
  ];
};

/**
 * What the host launch expects: the approved executable in the Session's
 * start directory, and a command line of the planned flags,
 * each once. A flag the host profile does not name, such as a settings
 * override or tool list, a plugin other than Maia's, or an MCP config other
 * than Maia's worker server, fails the launch.
 */
export type ExpectedClaudeHostSpawn = {
  readonly activation: ExecutorSessionActivationInput;
  readonly executable: string;
  readonly plugin?: ClaudeWorkerPlugin;
  readonly sessionUuid: string;
  readonly workerMcp?: WorkerMcpLaunch;
};

export const requireExpectedClaudeHostSpawn = (
  request: SpawnOptions | undefined,
  expected: ExpectedClaudeHostSpawn,
): NodeRuntimeError | SpawnOptions => {
  if (request === undefined)
    return refused("The Agent SDK did not request a Claude process.");
  if (request.command !== expected.executable)
    return refused("The Agent SDK asked for a different Claude executable.");
  if (request.cwd !== launchDirectory(expected.activation))
    return refused("The Agent SDK asked for a different working directory.");
  const flags = sdkFlags(request.args, HOST_FLAGS);
  const given = (flags ?? []).map((flag) =>
    flag.value === undefined ? flag.name : `${flag.name} ${flag.value}`,
  );
  return flags !== undefined &&
    isDeepStrictEqual(given.toSorted(), plannedHostFlags(expected).toSorted())
    ? request
    : refused(
        "The Agent SDK asked for a flag outside the host-authority profile.",
      );
};
