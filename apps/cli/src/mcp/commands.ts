import type { CoordinatorToolOperation } from "@maiaos/sdk";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  type CliServices,
  type CommandContext,
  type CommandEffect,
  LOCAL_NODE,
  requireNoArguments,
} from "../command-line/index.js";
import { refused } from "../fleet/index.js";
import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

import type { ToolReach } from "./routing.js";
import type { ToolFleet } from "./server.js";

export type McpCliDependencies = {
  /** One coordinator tool call on this Node, as the coordinator. */
  readonly callCoordinatorTool: (
    operation: CoordinatorToolOperation,
    input: unknown,
  ) => CliNodeEffect<unknown>;
  readonly serveMcp: (
    version: string,
    worker?: boolean,
    fleet?: ToolFleet,
  ) => Effect.Effect<number, unknown, CliServices>;
};

/** One coordinator tool on `node`'s Node, as the coordinator, so that Node's coordinator gate decides it. */
const coordinatorTool =
  (node: CliNodeOperations): McpCliDependencies["callCoordinatorTool"] =>
  (operation, input) =>
    Effect.promise(() => import("./calls.js")).pipe(
      Effect.flatMap((module) =>
        module.callCoordinator(node.asCoordinator())(operation, input),
      ),
    );

/** The server reaches the Node as a coordinator, never as the person; a Session's server reaches its own Node alone. */
export const makeMcpClient = (node: CliNodeOperations): McpCliDependencies => ({
  callCoordinatorTool: coordinatorTool(node),
  serveMcp: (version, worker = false, fleet) =>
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
            {
              worker: session,
              ...(session || fleet === undefined ? {} : { fleet }),
            },
          );
        }),
      ),
    ),
});

/**
 * The registered remote Nodes as the coordinator reaches them, each bound
 * once, so one bridge per Node serves the whole MCP session. A bridge that
 * closes reopens from the registry; an open one keeps its host until the
 * session ends, even if someone registers its name again elsewhere.
 */
const fleetOf = ({
  bindNode,
  dependencies,
  node,
}: CommandContext): ToolFleet => {
  const bound = new Map<string, ToolReach>();
  const bind = (name: string): ToolReach => {
    const known = bound.get(name);
    if (known !== undefined) return known;
    const call = bindNode?.(name).callCoordinatorTool;
    const reach: ToolReach = (operation, input) =>
      call === undefined
        ? Effect.succeed(
            refused("internal_error", `Node ${name} has no coordinator tools.`),
          )
        : call(operation, input);
    bound.set(name, reach);
    return reach;
  };
  return {
    bind: bindNode && bind,
    chosen: node !== undefined,
    listRemoteNodes: dependencies.listRemoteNodes,
    node: node ?? LOCAL_NODE,
  };
};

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
  return Effect.orDie(
    serveMcp(context.version, worker, worker ? undefined : fleetOf(context)),
  );
};
