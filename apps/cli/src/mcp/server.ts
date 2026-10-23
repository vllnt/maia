import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import {
  coordinatorToolDefinitions,
  type SessionRole,
  type WorkerToolDefinition,
  workerToolDefinitions,
} from "@maiaos/sdk";
import {
  Cause,
  Context,
  Crypto,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Predicate,
} from "effect";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import type { Stdio } from "effect/Stdio";

import type { CliNodeOperations, CliNodeResult } from "../local-node/index.js";

import {
  COORDINATOR_CALLS,
  type CoordinatorCall,
  WORKER_CALLS,
} from "./calls.js";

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
const toolFor = (definition: WorkerToolDefinition): McpSchema.Tool =>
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
  definition: WorkerToolDefinition,
): Effect.Effect<CoordinatorCall> => {
  const call =
    WORKER_CALLS.get(definition.operation) ??
    [...COORDINATOR_CALLS].find(
      ([operation]) => operation === definition.operation,
    )?.[1];
  return call === undefined
    ? Effect.die(new Error(`No SDK call for ${definition.operation}.`))
    : Effect.succeed(call);
};

/**
 * The Session credential's own role, read from the Node. Anything but a clear
 * `orchestrator` answer is the worker role, so a failed read never widens the tools.
 */
const sessionRole = (
  node: CliNodeOperations,
): Effect.Effect<SessionRole, never, Crypto.Crypto> => {
  const show = WORKER_CALLS.get("context.show");
  return show === undefined
    ? Effect.succeed("worker")
    : show(node, {}).pipe(
        Effect.map((result) =>
          result.ok &&
          Predicate.hasProperty(result.value, "role") &&
          result.value.role === "orchestrator"
            ? "orchestrator"
            : "worker",
        ),
      );
};

const registerTools = (
  node: CliNodeOperations,
  definitions: readonly WorkerToolDefinition[],
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const crypto = yield* Crypto.Crypto;
    yield* Effect.forEach(
      definitions,
      (definition) =>
        Effect.flatMap(callFor(definition), (call) =>
          server.addTool({
            annotations: Context.empty(),
            handle: (payload: unknown) =>
              call(node, payload).pipe(
                Effect.provideService(Crypto.Crypto, crypto),
                Effect.map(toolResult),
              ),
            tool: toolFor(definition),
          }),
        ),
      { discard: true },
    );
  });

/**
 * The coordinator MCP server over any `Stdio`; `maia mcp` provides the process's own.
 * A worker asks the Node for its role before the server starts, so the first
 * `tools/list` never races that round trip.
 */
export const coordinatorMcpLayer = (
  node: CliNodeOperations,
  version: string,
  worker = false,
): Layer.Layer<never, Cause.IllegalArgumentError, Crypto.Crypto | Stdio> =>
  Layer.unwrap(
    (worker
      ? Effect.map(sessionRole(node), workerToolDefinitions)
      : Effect.succeed(coordinatorToolDefinitions())
    ).pipe(
      Effect.map((definitions) =>
        Layer.effectDiscard(registerTools(node, definitions)).pipe(
          Layer.provide(
            McpServer.layerStdio({
              name: "maia",
              protocols: [McpProtocol.v2025_06_18],
              version,
            }),
          ),
        ),
      ),
    ),
  );

/**
 * Serves until the client closes standard input, which ends the server cleanly.
 * Standard output carries the protocol alone, so logs go to standard error.
 * The server runs on its own child fiber: the stdio protocol ends by
 * interrupting the fiber that built it, and that must not be the caller's.
 */
export const serveCoordinatorMcp = (
  node: CliNodeOperations,
  version: string,
  options: {
    readonly stdio?: Layer.Layer<Stdio>;
    readonly worker?: boolean;
  } = {},
): Effect.Effect<number, never, Crypto.Crypto> =>
  Layer.launch(coordinatorMcpLayer(node, version, options.worker)).pipe(
    Effect.provide(options.stdio ?? NodeStdio.layer),
    Effect.provideService(Logger.LogToStderr, true),
    Effect.forkChild,
    Effect.flatMap(Fiber.await),
    Effect.map((exit) =>
      Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause) ? 0 : 1,
    ),
  );
