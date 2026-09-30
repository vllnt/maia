import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import {
  type CoordinatorToolDefinition,
  coordinatorToolDefinitions,
} from "@maiaos/sdk";
import { Cause, Context, Effect, Exit, Layer, Logger } from "effect";
import type { Stdio } from "effect/Stdio";
import { McpProtocol, McpSchema, McpServer } from "effect/unstable/ai";

import type { CliNodeOperations, CliNodeResult } from "../local-node/client.js";

import { COORDINATOR_CALLS, type CoordinatorCall } from "./calls.js";

/** Compact JSON text; a failure carries the Node error and any command id to reconcile. */
export const toolResult = (
  result: CliNodeResult<unknown>,
): McpSchema.CallToolResult =>
  result.ok
    ? new McpSchema.CallToolResult({
        content: [{ text: JSON.stringify(result.value), type: "text" }],
      })
    : new McpSchema.CallToolResult({
        content: [
          {
            text: JSON.stringify({
              error: result.error,
              ...(result.recovery === undefined
                ? {}
                : { recovery: result.recovery }),
            }),
            type: "text",
          },
        ],
        isError: true,
      });

/** Every tool is idempotent: a mutation repeated with its command id replays the first receipt. */
const toolFor = (definition: CoordinatorToolDefinition): McpSchema.Tool =>
  new McpSchema.Tool({
    annotations: {
      destructiveHint: definition.destructive,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: definition.readOnly,
    },
    description: definition.description,
    inputSchema: definition.inputSchema,
    name: definition.name,
  });

const callFor = (
  definition: CoordinatorToolDefinition,
): Effect.Effect<CoordinatorCall> => {
  const call = COORDINATOR_CALLS.get(definition.operation);
  return call === undefined
    ? Effect.die(new Error(`No SDK call for ${definition.operation}.`))
    : Effect.succeed(call);
};

const registerTools = (node: CliNodeOperations) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    yield* Effect.forEach(
      coordinatorToolDefinitions(),
      (definition) =>
        Effect.flatMap(callFor(definition), (call) =>
          server.addTool({
            annotations: Context.empty(),
            handle: (payload: unknown) =>
              Effect.promise(() => call(node, payload)).pipe(
                Effect.map(toolResult),
              ),
            tool: toolFor(definition),
          }),
        ),
      { discard: true },
    );
  });

/** The coordinator MCP server over any `Stdio`; `maia mcp` provides the process's own. */
export const coordinatorMcpLayer = (
  node: CliNodeOperations,
  version: string,
): Layer.Layer<never, Cause.IllegalArgumentError, Stdio> =>
  Layer.effectDiscard(registerTools(node)).pipe(
    Layer.provide(
      McpServer.layerStdio({
        name: "maia",
        protocols: [McpProtocol.v2025_06_18],
        version,
      }),
    ),
  );

/**
 * Serves until the client closes standard input, which ends the server cleanly.
 * Standard output carries the protocol alone, so logs go to standard error.
 */
export const serveCoordinatorMcp = (
  node: CliNodeOperations,
  version: string,
  stdio: Layer.Layer<Stdio> = NodeStdio.layer,
): Promise<number> =>
  Effect.runPromiseExit(
    Layer.launch(coordinatorMcpLayer(node, version)).pipe(
      Effect.provide(stdio),
      Effect.provideService(Logger.LogToStderr, true),
    ),
  ).then((exit) =>
    Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause) ? 0 : 1,
  );
