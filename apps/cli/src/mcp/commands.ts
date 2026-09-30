import { requireNoArguments } from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import type { CliNodeOperations } from "../local-node/client.js";

export type McpCliDependencies = {
  readonly serveMcp: (version: string) => Promise<number>;
};

export const makeMcpClient = (node: CliNodeOperations): McpCliDependencies => ({
  serveMcp: (version) =>
    import("./server.js").then((module) =>
      module.serveCoordinatorMcp(node, version),
    ),
});

/** `maia mcp`: coordinator tools for Claude Code or Codex over stdio. */
export const runMcpCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  requireNoArguments(tokens, "MCP");
  const { serveMcp } = context.dependencies;
  if (serveMcp === undefined)
    return Promise.reject(new Error("The MCP server is unavailable."));
  return serveMcp(context.version);
};
