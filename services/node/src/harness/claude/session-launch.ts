import { dirname, join } from "node:path";

import type {
  HookCallback,
  Options,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import {
  APPROVAL_TTL_MILLISECONDS,
  type Connection,
  SESSION_EFFORT_LEVELS,
} from "@maiaos/protocol";
import { Effect, type FileSystem } from "effect";

import { leasedPortsEnvironment } from "../../port-lease/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ProcessResourceLaunchRequest,
  ProcessResourceOwner,
} from "../../runtime/process/resource/contract/index.js";
import {
  MAIA_WORKER_SKILL,
  workerSkillInjected,
} from "../../worker-skill/index.js";
import type {
  ActivationPreparation,
  ExecutorEffort,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";
import {
  claudeGatewayEnvironment,
  type GatewayLaunch,
} from "../gateway/index.js";
import {
  WORKER_MCP_SERVER,
  WORKER_MCP_TOOLS,
  type WorkerMcpLaunch,
} from "../worker-mcp/index.js";

import { toolsFor } from "./policy.js";
import { ASK_USER_QUESTION_TOOL } from "./turns.js";

const inheritedKeys = ["HOME", "LANG", "LC_ALL", "PATH", "USER"] as const;

/** Variables the SDK itself adds to identify an SDK-driven Claude process. */
const sdkKeys = new Set([
  "CLAUDE_AGENT_SDK_CLIENT_APP",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SDK_READS_SESSION_STATE",
]);

/** Flags that would widen the worker profile; any of them refuses the launch. */
const forbiddenFlags = [
  "--allow-dangerously-skip-permissions",
  "--dangerously-skip-permissions",
  "--mcp-config",
  "--plugin-dir",
  "--add-dir",
];

export const claudeSessionTemporaryDirectory = (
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
    "tmp",
  );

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
  /** The Session's own credential and the Node origin; never the operator's bearer. */
  readonly sessionCredential?: Readonly<Record<string, string>>;
}): Record<string, string> =>
  Object.fromEntries([
    ...Object.entries(leasedPortsEnvironment(input.leasedPorts ?? [])),
    ...Object.entries(input.sessionCredential ?? {}),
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
 * The Bash sandbox of a coding worker: commands write to the worktree and the
 * Session's private temp and nowhere else, cannot read the user's home, the
 * Node's state (other accounts' roots) or sibling worktrees, never see a
 * gateway's bearer token (`ANTHROPIC_AUTH_TOKEN`), reach no network, and can
 * never run outside the sandbox. Claude's own tools stay under the
 * PreToolUse guard instead.
 */
export const claudeWorkerSandbox = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly home?: string;
}): NonNullable<Options["sandbox"]> => {
  const worktree = input.activation.workingDirectory;
  const temporary = claudeSessionTemporaryDirectory(input.activation);
  return {
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: true,
    credentials: { envVars: [{ mode: "deny", name: "ANTHROPIC_AUTH_TOKEN" }] },
    enabled: true,
    failIfUnavailable: true,
    filesystem: {
      allowRead: [worktree, temporary],
      allowWrite: [worktree, temporary],
      denyRead: [
        ...new Set([
          ...(input.home === undefined ? [] : [input.home]),
          ...USER_ROOTS,
          input.activation.nodePrivateRoot,
          dirname(worktree),
          dirname(dirname(worktree)),
        ]),
      ],
    },
    network: { allowedDomains: [] },
  };
};

/** A coding worker's Bash runs in its sandbox; a reading worker has no Bash. */
const sandboxFor = (
  activation: ExecutorSessionActivationInput,
  environment: Record<string, string>,
): Pick<Options, "sandbox"> => {
  if (activation.access !== "write") return {};
  const home = environment.HOME;
  return {
    sandbox: claudeWorkerSandbox({
      activation,
      ...(home === undefined ? {} : { home }),
    }),
  };
};

/**
 * The guard waits for a person at most for an approval's lifetime, then
 * denies; the hook's own deadline stays beyond that, so Claude never treats
 * a waiting guard as a failed hook.
 */
const GUARD_TIMEOUT_SECONDS = APPROVAL_TTL_MILLISECONDS / 1000 + 60;

/**
 * A coding worker with a person to answer also gets AskUserQuestion, and
 * the Skill tool when Maia injected its worker Skill plugin.
 */
const workerTools = (input: {
  readonly activation: Pick<ExecutorSessionActivationInput, "access">;
  readonly questions?: boolean;
  readonly workerPlugin?: ClaudeWorkerPlugin;
}): string[] => [
  ...toolsFor(input.activation.access),
  ...(input.questions === true && input.activation.access === "write"
    ? [ASK_USER_QUESTION_TOOL]
    : []),
  ...(input.workerPlugin === undefined ? [] : ["Skill"]),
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

const workerMcpServers = (
  launch: undefined | WorkerMcpLaunch,
): NonNullable<Options["mcpServers"]> =>
  launch === undefined
    ? {}
    : {
        [WORKER_MCP_SERVER]: {
          args: [...launch.args],
          command: launch.command,
        },
      };

const workerMcpOptions = (input: {
  readonly activation: Pick<ExecutorSessionActivationInput, "access">;
  readonly questions?: boolean;
  readonly workerMcp?: WorkerMcpLaunch;
  readonly workerPlugin?: ClaudeWorkerPlugin;
}): Pick<Options, "allowedTools" | "mcpServers" | "strictMcpConfig"> => ({
  allowedTools: [
    ...workerTools(input),
    ...(input.workerMcp === undefined
      ? []
      : WORKER_MCP_TOOLS.map((name) => `mcp__${WORKER_MCP_SERVER}__${name}`)),
  ],
  mcpServers: workerMcpServers(input.workerMcp),
  strictMcpConfig: true,
});

/** The level Claude Code's `--effort` defines, or none: the Node never maps one level to another. */
export const claudeEffort = (effort: ExecutorEffort | undefined) =>
  SESSION_EFFORT_LEVELS["claude-code"].find((level) => level === effort);

/**
 * The Session's effort, and an Agent's instruction as its system prompt; a
 * Session without an instruction keeps the SDK default.
 */
const executorOptions = (
  executor: ExecutorSessionActivationInput["executor"],
): Pick<Options, "effort" | "systemPrompt"> => {
  const level = claudeEffort(executor.effort);
  return {
    ...(level === undefined ? {} : { effort: level }),
    ...(executor.instruction === undefined
      ? {}
      : { systemPrompt: executor.instruction }),
  };
};

/**
 * Maia's Claude worker profiles: no filesystem settings or external MCP. A
 * reading worker gets Read, Grep and Glob; a coding worker also gets the
 * editors and Bash in its sandbox, and the Skill tool for the Skills of
 * Maia's worker plugin when it has one. The PreToolUse guard confines each
 * call to the worktree.
 */
export const claudeSessionOptions = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly environment: Record<string, string>;
  readonly executable: string;
  readonly guard: HookCallback;
  /** A coding worker with a person to answer also gets AskUserQuestion. */
  readonly questions?: boolean;
  readonly sessionUuid: string;
  readonly spawn: NonNullable<Options["spawnClaudeCodeProcess"]>;
  readonly workerMcp?: WorkerMcpLaunch;
  /** Maia's worker Skill plugin folder and the Skills it carries. */
  readonly workerPlugin?: ClaudeWorkerPlugin;
}): Options => ({
  ...workerMcpOptions(input),
  cwd: input.activation.workingDirectory,
  ...executorOptions(input.activation.executor),
  env: input.environment,
  hooks: Object.fromEntries([
    ["PreToolUse", [{ hooks: [input.guard], timeout: GUARD_TIMEOUT_SECONDS }]],
  ]),
  includePartialMessages: true,
  pathToClaudeCodeExecutable: input.executable,
  permissionMode: "dontAsk",
  ...sandboxFor(input.activation, input.environment),
  settingSources: [],
  ...workerSkillOptions(input.workerPlugin),
  spawnClaudeCodeProcess: input.spawn,
  tools: workerTools(input),
  ...(input.activation.request.kind === "resume"
    ? { resume: input.sessionUuid }
    : { sessionId: input.sessionUuid }),
});

const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

/** The arguments without Maia's own worker Skill plugin, its one admitted plugin. */
const withoutWorkerPlugin = (
  arguments_: readonly string[],
  pluginDirectory: string | undefined,
): readonly string[] =>
  arguments_.filter(
    (argument, index) =>
      pluginDirectory === undefined ||
      !(
        (argument === "--plugin-dir-no-mcp" &&
          arguments_[index + 1] === pluginDirectory) ||
        (argument === pluginDirectory &&
          arguments_[index - 1] === "--plugin-dir-no-mcp")
      ),
  );

/** Remove the exact trusted MCP config; unexpected or duplicate flags still fail. */
const withoutWorkerMcp = (
  arguments_: readonly string[],
  launch: undefined | WorkerMcpLaunch,
): NodeRuntimeError | readonly string[] => {
  if (launch === undefined) return arguments_;
  const planned = JSON.stringify({ mcpServers: workerMcpServers(launch) });
  const at = arguments_.indexOf("--mcp-config");
  if (
    at < 0 ||
    arguments_[at + 1] !== planned ||
    !arguments_.includes("--strict-mcp-config")
  )
    return refused("The Agent SDK changed the worker MCP configuration.");
  return arguments_.filter((_, index) => index !== at && index !== at + 1);
};

/** Checks what the SDK asked to launch before the manager starts anything. */
export const requireExpectedClaudeSpawn = (
  request: SpawnOptions | undefined,
  expected: {
    readonly executable: string;
    /** Maia's worker Skill plugin, admitted without MCP discovery. */
    readonly pluginDirectory?: string;
    readonly workerMcp?: WorkerMcpLaunch;
    readonly workingDirectory: string;
  },
): NodeRuntimeError | SpawnOptions => {
  if (request === undefined)
    return refused("The Agent SDK did not request a Claude process.");
  if (request.command !== expected.executable)
    return refused("The Agent SDK asked for a different Claude executable.");
  if (request.cwd !== expected.workingDirectory)
    return refused("The Agent SDK asked for a different working directory.");
  const arguments_ = withoutWorkerMcp(request.args, expected.workerMcp);
  if (!Array.isArray(arguments_)) return arguments_ as NodeRuntimeError;
  const flags = withoutWorkerPlugin(
    arguments_,
    expected.pluginDirectory,
  ).filter((argument) =>
    forbiddenFlags.some((flag) => argument.startsWith(flag)),
  );
  return flags.length === 0
    ? request
    : refused("The Agent SDK asked for a flag outside the worker profile.");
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

/** Session-lifetime bounds, matching the cooperative Codex executor tier. */
const claudeSessionResourceLimits = {
  maximumCpuTimeMilliseconds: 12 * 60 * 60 * 1000,
  maximumMemoryBytes: 4 * 1024 * 1024 * 1024,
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
  maximumPendingOutputBytes: 256 * 1024,
} as const;

export type ClaudeSessionOwner = ProcessResourceOwner & {
  readonly commandId: string;
  readonly kind: "claude-code-session";
  readonly sessionId: string;
  readonly workspaceId: string;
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
  limits: claudeSessionResourceLimits,
  owner: {
    commandId: input.activation.commandId,
    kind: "claude-code-session",
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  ...(input.readDenials === undefined || input.readDenials.length === 0
    ? {}
    : { readDenials: input.readDenials }),
  standardInput: "pipe",
  streamLimits: claudeStreamLimits,
  workingDirectory: input.activation.workingDirectory,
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
 * The plugin carrying the `maia-worker` Skill when this launch's
 * preparation injected that exact Skill, written or repaired first; none
 * otherwise.
 */
export const claudeWorkerPlugin = (
  files: FileSystem.FileSystem,
  nodePrivateRoot: string,
  preparation?: ActivationPreparation,
): Effect.Effect<ClaudeWorkerPlugin | undefined, NodeRuntimeError> => {
  if (!workerSkillInjected(preparation?.skills ?? [])) return Effect.undefined;
  const directory = claudeWorkerPluginDirectory(nodePrivateRoot);
  return writePlugin(files, directory).pipe(
    Effect.as({ directory, skills: [CLAUDE_WORKER_SKILL] }),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Claude worker Skill plugin could not be written.",
      ),
    ),
  );
};
