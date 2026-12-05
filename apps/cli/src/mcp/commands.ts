import type { CoordinatorToolOperation } from "@maiaos/sdk";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  LOCAL_NODE,
  parseOptions,
  requirePositionals,
} from "../command-line/index.js";
import { refused } from "../fleet/index.js";
import type {
  CliNodeEffect,
  CliNodeOperations,
  SessionCredentialFile,
} from "../local-node/index.js";

import type { ToolReach } from "./routing.js";
import type { ToolFleet } from "./server.js";

export type McpCliDependencies = {
  /** One coordinator tool call on this Node, as the coordinator. */
  readonly callCoordinatorTool: (
    operation: CoordinatorToolOperation,
    input: unknown,
  ) => CliNodeEffect<unknown>;
  /** `worker` is a worker server; a credential file makes it one that reads its Session from the file. */
  readonly serveMcp: (
    version: string,
    worker?: boolean | SessionCredentialFile,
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
            worker !== false ||
            Option.isSome(credential) ||
            Option.isSome(origin);
          const file = typeof worker === "object" ? worker : undefined;
          return yield* module.serveCoordinatorMcp(
            session ? node.asSession(file) : node.asCoordinator(),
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

const CREDENTIAL_FILE = "--credential-file";
const ORIGIN = "--origin";

/**
 * Whether `mcp` serves a worker, and the credential file and origin a Node
 * passes `mcp --worker`: both or neither, and never without `--worker`. Without
 * them the worker reads its launch environment.
 */
const workerOf = (
  tokens: readonly string[],
): boolean | SessionCredentialFile => {
  const parsed = parseOptions(
    tokens,
    new Set([CREDENTIAL_FILE, ORIGIN]),
    new Set(["--worker"]),
  );
  requirePositionals(parsed.positionals, 0);
  const worker = parsed.flags.has("--worker");
  const path = parsed.options.get(CREDENTIAL_FILE);
  const origin = parsed.options.get(ORIGIN);
  if (path === undefined && origin === undefined) return worker;
  if (path === undefined || origin === undefined || !worker)
    throw new CliArgumentError(
      `Options '${CREDENTIAL_FILE}' and '${ORIGIN}' go together, with '--worker'.`,
    );
  return { origin, path };
};

/** `maia mcp`: coordinator tools for Claude Code or Codex over stdio. */
export const runMcpCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const worker = workerOf(tokens);
  const { serveMcp } = context.dependencies;
  if (serveMcp === undefined)
    return Effect.die(new Error("The MCP server is unavailable."));
  return Effect.orDie(
    serveMcp(
      context.version,
      worker,
      worker === false ? fleetOf(context) : undefined,
    ),
  );
};
