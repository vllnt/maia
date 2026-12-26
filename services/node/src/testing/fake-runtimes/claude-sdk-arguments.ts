import type { ClaudeQueryFunction } from "../../harness/claude/index.js";

type QueryOptions = Parameters<ClaudeQueryFunction>[0]["options"];

/** The MCP and plugin flags, as the Agent SDK writes them. */
const toolingArguments = (options: QueryOptions): string[] => [
  ...(Object.keys(options.mcpServers ?? {}).length === 0
    ? []
    : ["--mcp-config", JSON.stringify({ mcpServers: options.mcpServers })]),
  ...(options.plugins ?? []).flatMap((plugin) => [
    plugin.skipMcpDiscovery === true ? "--plugin-dir-no-mcp" : "--plugin-dir",
    plugin.path,
  ]),
];

/** The settings and permission flags, as the Agent SDK writes them. */
const settingsArguments = (options: QueryOptions): string[] => [
  ...(options.sandbox === undefined
    ? []
    : ["--settings", JSON.stringify({ sandbox: options.sandbox })]),
  `--setting-sources=${(options.settingSources ?? []).join(",")}`,
  ...(options.permissionMode === undefined
    ? []
    : ["--permission-mode", options.permissionMode]),
  // The Agent SDK adds the stdio permission tool when a callback exists.
  ...(options.canUseTool === undefined
    ? []
    : ["--permission-prompt-tool", "stdio"]),
];

/** The session and tool-list flags, as the Agent SDK writes them. */
const sessionArguments = (options: QueryOptions): string[] => [
  ...(options.resume === undefined ? [] : [`--resume=${options.resume}`]),
  ...(options.sessionId === undefined
    ? []
    : [`--session-id=${options.sessionId}`]),
  ...(options.disallowedTools === undefined
    ? []
    : ["--disallowedTools", options.disallowedTools.join(",")]),
  ...Object.entries(options.extraArgs ?? {}).flatMap(([name, value]) =>
    typeof value === "string" ? [`--${name}`, value] : [`--${name}`],
  ),
];

/** Every flag the Agent SDK writes from its options, after the leading ones. */
export const sdkArguments = (options: QueryOptions): string[] => [
  ...toolingArguments(options),
  ...settingsArguments(options),
  ...sessionArguments(options),
];
