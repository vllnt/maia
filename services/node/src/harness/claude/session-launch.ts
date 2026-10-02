import { join } from "node:path";

import type {
  HookCallback,
  Options,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type { Connection } from "@maiaos/protocol";

import { leasedPortsEnvironment } from "../../port-lease/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ProcessResourceLaunchRequest,
  ProcessResourceOwner,
} from "../../runtime/process/resource/contract/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";
import {
  claudeGatewayEnvironment,
  type GatewayLaunch,
} from "../gateway/index.js";

import { READ_ONLY_TOOLS } from "./policy.js";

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
 * Maia's Claude read profile: no filesystem settings, hooks or MCP; Claude
 * gets Read, Grep and Glob, and the PreToolUse guard confines each call to
 * the worktree.
 */
export const claudeSessionOptions = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly environment: Record<string, string>;
  readonly executable: string;
  readonly guard: HookCallback;
  readonly sessionUuid: string;
  readonly spawn: NonNullable<Options["spawnClaudeCodeProcess"]>;
}): Options => ({
  allowedTools: [...READ_ONLY_TOOLS],
  cwd: input.activation.workingDirectory,
  env: input.environment,
  hooks: Object.fromEntries([["PreToolUse", [{ hooks: [input.guard] }]]]),
  includePartialMessages: true,
  mcpServers: {},
  pathToClaudeCodeExecutable: input.executable,
  permissionMode: "dontAsk",
  settingSources: [],
  spawnClaudeCodeProcess: input.spawn,
  strictMcpConfig: true,
  tools: [...READ_ONLY_TOOLS],
  ...(input.activation.request.kind === "resume"
    ? { resume: input.sessionUuid }
    : { sessionId: input.sessionUuid }),
});

const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

/** Checks what the SDK asked to launch before the manager starts anything. */
export const requireExpectedClaudeSpawn = (
  request: SpawnOptions | undefined,
  expected: { readonly executable: string; readonly workingDirectory: string },
): NodeRuntimeError | SpawnOptions => {
  if (request === undefined)
    return refused("The Agent SDK did not request a Claude process.");
  if (request.command !== expected.executable)
    return refused("The Agent SDK asked for a different Claude executable.");
  if (request.cwd !== expected.workingDirectory)
    return refused("The Agent SDK asked for a different working directory.");
  const flags = request.args.filter((argument) =>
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
