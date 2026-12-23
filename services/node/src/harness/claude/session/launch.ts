import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";

import { mcpServerKey } from "../../../mcp-servers/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  sandboxSocketBytes,
  UNIX_SOCKET_PATH_BYTES,
} from "../../../runtime/session-temporary/index.js";
import type {
  ExecutorSelection,
  ExecutorSessionActivationInput,
} from "../../conversation/index.js";
import type { GatewayLaunch } from "../../gateway/index.js";
import {
  WORKER_MCP_SERVER,
  WORKER_MCP_TOOLS,
  type WorkerMcpLaunch,
} from "../../worker-mcp/index.js";
import {
  claudeDenialRules,
  claudeEffort,
  type ClaudeHostOptionsInput,
  claudeHostPermission,
  type ClaudeSessionOptionsInput,
  type ClaudeWorkerPlugin,
  GUARD_TIMEOUT_SECONDS,
  HOST_SETTING_SOURCES,
  hostMcpOptions,
  hostPermissionOptions,
  hostPluginOptions,
  launchDirectory,
  reopensConversation,
  settingsFor,
  workerMcpServers,
} from "../launch/index.js";
import { sdkNull } from "../messages/index.js";
import { TOOL_SEARCH, toolsFor } from "../policy/index.js";
import { ASK_USER_QUESTION_TOOL } from "../turns/index.js";
export {
  CLAUDE_WORKER_SKILL,
  claudeSessionPluginDirectory,
  type ClaudeWorkerPlugin,
  claudeWorkerPlugin,
  claudeWorkerPluginDirectory,
} from "../launch/index.js";
export {
  claudeEffort,
  claudeLaunchEnvironment,
  claudeSessionConfigDirectory,
  claudeSessionEnvironment,
  claudeSessionLaunchRequest,
  type ClaudeSessionOwner,
  claudeSessionSettingsFile,
  claudeSessionTemporaryDirectory,
  launchDirectory,
  reopensConversation,
  sdkKeys,
} from "../launch/index.js";
export {
  type ClaudeSettingsFile,
  refused,
  requireExpectedClaudeSpawn,
  type SdkFlag,
  sdkFlags,
} from "../launch/index.js";
export {
  claudeEndpointSettings,
  type ClaudeWorkerEndpoint,
  claudeWorkerSandbox,
} from "../launch/index.js";
export {
  claudeHostPermission,
  type ExpectedClaudeHostSpawn,
  hostPermissionValid,
  requireExpectedClaudeHostSpawn,
} from "../launch/index.js";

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
