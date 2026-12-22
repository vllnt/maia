import { isDeepStrictEqual } from "node:util";

import type {
  CanUseTool,
  Options,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { SESSION_PERMISSION_MODES } from "@maiaos/protocol";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ExecutorSessionActivationInput } from "../../conversation/index.js";
import type { WorkerMcpLaunch } from "../../worker-mcp/index.js";

import {
  claudeEffort,
  launchDirectory,
  reopensConversation,
} from "./environment.js";
import type { ClaudeWorkerPlugin } from "./plugin.js";
import { refused, sdkFlags, workerMcpServers } from "./spawn.js";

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

export const HOST_SETTING_SOURCES = ["user", "project", "local"] as const;

/** Maia's worker MCP server as SDK options, beside the user's own servers. */
export const hostMcpOptions = (workerMcp: undefined | WorkerMcpLaunch) =>
  workerMcp === undefined ? {} : { mcpServers: workerMcpServers(workerMcp) };

/**
 * Maia's plugin as SDK options, without a Skills filter: the user's own
 * Skills stay listed beside it.
 */
export const hostPluginOptions = (plugin: ClaudeWorkerPlugin | undefined) =>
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
export const hostPermissionOptions = (
  permission: ReturnType<typeof claudeHostPermission>,
) => ({
  ...(permission === undefined ? {} : { permissionMode: permission }),
  ...(permission === "bypassPermissions"
    ? { allowDangerouslySkipPermissions: true }
    : {}),
});

export type ClaudeHostOptionsInput = {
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
