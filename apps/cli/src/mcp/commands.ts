import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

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
    worker?: boolean,
  ) => Effect.Effect<number, unknown, CliServices>;
};

/** The server reaches the Node as a coordinator, never as the person. */
export const makeMcpClient = (node: CliNodeOperations): McpCliDependencies => ({
  serveMcp: (version, worker = false) =>
    Effect.promise(() => import("./server.js")).pipe(
      Effect.flatMap((module) =>
        Effect.gen(function* () {
          const credential = yield* Config.option(
            Config.String("MAIA_SESSION_CREDENTIAL"),
          );
          const origin = yield* Config.option(
            Config.String("MAIA_NODE_ORIGIN"),
          );
          const session =
            worker || Option.isSome(credential) || Option.isSome(origin);
          return yield* module.serveCoordinatorMcp(
            session ? node.asSession() : node.asCoordinator(),
            version,
            { worker: session },
          );
        }),
      ),
    ),
});

/** `maia mcp`: coordinator tools for Claude Code or Codex over stdio. */
export const runMcpCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const worker = tokens[0] === "--worker";
  requireNoArguments(worker ? tokens.slice(1) : tokens, "MCP");
  const { serveMcp } = context.dependencies;
  if (serveMcp === undefined)
    return Effect.die(new Error("The MCP server is unavailable."));
  return Effect.orDie(serveMcp(context.version, worker));
};
