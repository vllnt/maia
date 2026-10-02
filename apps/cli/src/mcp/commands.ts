import * as Effect from "effect/Effect";

import {
  type CliServices,
  type CommandContext,
  type CommandEffect,
  requireNoArguments,
} from "../command-line/index.js";
import type { CliNodeOperations } from "../local-node/index.js";

export type McpCliDependencies = {
  readonly serveMcp: (
    version: string,
  ) => Effect.Effect<number, unknown, CliServices>;
};

/** The server reaches the Node as a coordinator, never as the person. */
export const makeMcpClient = (node: CliNodeOperations): McpCliDependencies => ({
  serveMcp: (version) =>
    Effect.promise(() => import("./server.js")).pipe(
      Effect.flatMap((module) =>
        module.serveCoordinatorMcp(node.asCoordinator(), version),
      ),
    ),
});

/** `maia mcp`: coordinator tools for Claude Code or Codex over stdio. */
export const runMcpCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  requireNoArguments(tokens, "MCP");
  const { serveMcp } = context.dependencies;
  if (serveMcp === undefined)
    return Effect.die(new Error("The MCP server is unavailable."));
  return Effect.orDie(serveMcp(context.version));
};
