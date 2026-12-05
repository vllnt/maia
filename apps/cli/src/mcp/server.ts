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
  Data,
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
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { Stdio } from "effect/Stdio";

import type { Fleet } from "../fleet/index.js";
import type { CliNodeOperations } from "../local-node/index.js";

import {
  callCoordinator,
  COORDINATOR_CALLS,
  type CoordinatorCall,
  WORKER_CALLS,
} from "./calls.js";
import {
  isRoutedTool,
  routeToolCall,
  type ToolAnswer,
  type ToolReach,
} from "./routing.js";
import { makeSessionToolList, type SessionToolList } from "./session-tools.js";

/** How `maia mcp` reaches the other Nodes as the coordinator (D-175); the Node it serves is the local one. */
export type ToolFleet = Omit<Fleet<ToolReach>, "local"> & {
  readonly node: string;
};

/** A screenshot's PNG, which the agent sees as an image (the wire carries it base64), and its result without the bytes. */
const screenshotParts = (value: unknown) => {
  if (
    !Predicate.hasProperty(value, "method") ||
    value.method !== "browser.screenshot" ||
    !Predicate.hasProperty(value, "image") ||
    !Predicate.hasProperty(value.image, "data") ||
    typeof value.image.data !== "string"
  )
    return;
  const { data, ...image } = value.image;
  return { data, rest: { ...value, image } };
};

const successContent = (value: unknown) => {
  const screenshot = screenshotParts(value);
  return screenshot === undefined
    ? [{ text: JSON.stringify(value), type: "text" as const }]
    : [
        { text: JSON.stringify(screenshot.rest), type: "text" as const },
        {
          data: new Uint8Array(Buffer.from(screenshot.data, "base64")),
          mimeType: "image/png",
          type: "image" as const,
        },
      ];
};

/** Compact JSON text, plus a screenshot's image; a failure carries the Node error, any command id to reconcile, and a merged list's rows. */
export const toolResult = (result: ToolAnswer): McpSchema.CallToolResult =>
  result.ok
    ? new McpSchema.CallToolResult({ content: successContent(result.value) })
    : new McpSchema.CallToolResult({
        content: [
          {
            text: JSON.stringify({
              error: result.error,
              ...("recovery" in result && result.recovery !== undefined
                ? { recovery: result.recovery }
                : {}),
              ...("result" in result ? { result: result.result } : {}),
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

/** This Session's own `context.show` failed, so the server cannot know which tools its role holds. */
export class SessionRoleUnreadable extends Data.TaggedError(
  "SessionRoleUnreadable",
)<{ readonly message: string }> {}

/** A credential the Node cannot use: every tool refuses with that same error, so the worker tools hide nothing. */
const CREDENTIAL_FAILURES: ReadonlySet<string> = new Set([
  "authentication_failed",
  "configuration_invalid",
]);

/**
 * The Session credential's own role, read from the Node. A context with no
 * clear `orchestrator` role is the worker role, so a read never widens the
 * tools. Any other failed read fails the start with the Node's error, never
 * serving another role's tools in silence.
 */
const sessionRole = (
  node: CliNodeOperations,
): Effect.Effect<
  SessionRole,
  SessionRoleUnreadable,
  SecureRandom.SecureRandom
> => {
  const show = WORKER_CALLS.get("context.show");
  return show === undefined
    ? Effect.succeed("worker")
    : show(node, {}).pipe(
        Effect.flatMap((result) =>
          result.ok || CREDENTIAL_FAILURES.has(result.error.code)
            ? Effect.succeed<SessionRole>(
                result.ok &&
                  Predicate.hasProperty(result.value, "role") &&
                  result.value.role === "orchestrator"
                  ? "orchestrator"
                  : "worker",
              )
            : Effect.fail(
                new SessionRoleUnreadable({
                  message: `This Session's context.show failed (${result.error.code}: ${result.error.message}), so its tools are unknown.`,
                }),
              ),
        ),
        Effect.tapError((error) => Effect.logError(error.message)),
      );
};

type ToolHandler = (
  payload: unknown,
) => Effect.Effect<ToolAnswer, never, SecureRandom.SecureRandom>;

/** A worker's tool list, read with the Session's own credential. */
type ShownTools = SessionToolList<ToolAnswer, SecureRandom.SecureRandom>;

/** The list the Node shows this worker, read once before the server starts. */
const shownTools = (
  node: CliNodeOperations,
): Effect.Effect<ShownTools | undefined, never, SecureRandom.SecureRandom> => {
  const show = WORKER_CALLS.get("session.tools.show");
  return show === undefined
    ? Effect.die(new Error("No SDK call for session.tools.show."))
    : makeSessionToolList((payload) => show(node, payload));
};

/** The tool's call, across the fleet when the server has one and the tool routes. */
const answerFor =
  (node: CliNodeOperations, call: CoordinatorCall, fleet?: ToolFleet) =>
  (definition: WorkerToolDefinition): ToolHandler =>
  (payload) => {
    const { operation } = definition;
    if (fleet === undefined || !isRoutedTool(operation))
      return call(node, payload);
    const { node: name, ...others } = fleet;
    return routeToolCall(
      { ...others, local: { node: name, reach: callCoordinator(node) } },
      operation,
      payload,
    );
  };

/**
 * Lists a tool while the Session's list names it. The MCP server asks at
 * `tools/list` and again at the call, so it serves no tool the list hides.
 */
const listedWhile = (
  shown: ShownTools | undefined,
  name: string,
): Context.Context<never> =>
  shown === undefined
    ? Context.empty()
    : Context.make(McpSchema.EnabledWhen, () => shown.names(name));

/**
 * A worker's tool list follows the Node's answer: after each call the server
 * reads the list again and, when its names changed, tells the client before
 * the tool's result. `session_tools_show` is that read, with the groups to load.
 */
const answerShown = (
  server: McpServer.McpServer["Service"],
  shown: ShownTools,
): ((definition: WorkerToolDefinition, answer: ToolHandler) => ToolHandler) => {
  const read = (payload: unknown, answered?: ToolAnswer) =>
    Effect.flatMap(shown.show(payload), ({ answer, changed }) =>
      Effect.as(
        changed
          ? Effect.ignore(
              server.notifications["notifications/tools/list_changed"]({}),
            )
          : Effect.void,
        answered ?? answer,
      ),
    );
  return (definition, answer) => (payload) =>
    definition.operation === "session.tools.show"
      ? read(payload)
      : Effect.flatMap(answer(payload), (answered) => read({}, answered));
};

type ToolDefinitions = {
  readonly definitions: readonly WorkerToolDefinition[];
};

type ToolOptions = {
  readonly fleet?: ToolFleet | undefined;
  readonly shown?: ShownTools | undefined;
};

const registerTools = (
  node: CliNodeOperations,
  definitions: readonly WorkerToolDefinition[],
  { fleet, shown }: ToolOptions,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const crypto = yield* SecureRandom.SecureRandom;
    const following =
      shown === undefined ? undefined : answerShown(server, shown);
    yield* Effect.forEach(
      definitions,
      (definition) =>
        Effect.flatMap(callFor(definition), (call) => {
          const answer = answerFor(node, call, fleet)(definition);
          const handler = following?.(definition, answer) ?? answer;
          return server.addTool({
            annotations: listedWhile(shown, definition.name),
            handle: (payload: unknown) =>
              handler(payload).pipe(
                Effect.provideService(SecureRandom.SecureRandom, crypto),
                Effect.map(toolResult),
              ),
            tool: toolFor(definition),
          });
        }),
      { discard: true },
    );
  });

type McpStartError = Cause.IllegalArgumentError | SessionRoleUnreadable;

/**
 * The coordinator MCP server over any `Stdio`; `maia mcp` provides the process's own.
 * A worker asks the Node for its role and its tool list before the server
 * starts, so the first `tools/list` never races those round trips. A worker's
 * server has no fleet: a Session's credential reaches its own Node alone.
 */
export const coordinatorMcpLayer = (
  node: CliNodeOperations,
  version: string,
  {
    fleet,
    worker = false,
  }: { readonly fleet?: ToolFleet; readonly worker?: boolean } = {},
): Layer.Layer<never, McpStartError, SecureRandom.SecureRandom | Stdio> =>
  Layer.unwrap(
    Effect.map(
      worker
        ? Effect.all({
            definitions: Effect.map(sessionRole(node), workerToolDefinitions),
            shown: shownTools(node),
          })
        : Effect.succeed({ definitions: coordinatorToolDefinitions(), fleet }),
      ({ definitions, ...options }: ToolOptions & ToolDefinitions) =>
        Layer.effectDiscard(registerTools(node, definitions, options)).pipe(
          Layer.provide(
            McpServer.layerStdio({
              name: "maia",
              protocols: [McpProtocol.v2025_06_18],
              version,
            }),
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
    readonly fleet?: ToolFleet;
    readonly stdio?: Layer.Layer<Stdio>;
    readonly worker?: boolean;
  } = {},
): Effect.Effect<number, never, SecureRandom.SecureRandom> =>
  Layer.launch(coordinatorMcpLayer(node, version, options)).pipe(
    Effect.provide(options.stdio ?? NodeStdio.layer),
    Effect.provideService(Logger.LogToStderr, true),
    Effect.forkChild,
    Effect.flatMap(Fiber.await),
    Effect.map((exit) =>
      Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause) ? 0 : 1,
    ),
  );
