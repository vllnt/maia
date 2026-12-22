import {
  type BotRole,
  botToolDefinitions,
  NODE_API_MCP_PATH,
} from "@maiaos/protocol";
import { Effect, Layer, Predicate } from "effect";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpServer from "effect/ai/McpServer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import {
  type BotCaller,
  type BotMcpAnswer,
  type BotMcpCall,
  type BotMcpEndpoint,
  type BotMcpInput,
  CurrentBot,
  decodeMessage,
  registerTools,
  SUBSCRIPTION_METHOD,
} from "./tools.js";
export {
  type BotCaller,
  type BotMcpAnswer,
  type BotMcpCall,
  type BotMcpEndpoint,
  type BotMcpInput,
} from "./tools.js";

/** One MCP server for one role: it lists the tools of that role and no others. */
const makeRoleHandler = (input: BotMcpInput, role: BotRole) =>
  HttpRouter.toHttpEffect(
    Layer.effectDiscard(registerTools(input, botToolDefinitions(role))).pipe(
      Layer.provide(
        McpServer.layerHttp({
          name: "maia",
          path: NODE_API_MCP_PATH,
          protocols: [McpProtocol.v2026_07_28],
          version: input.version,
        }),
      ),
    ),
  ).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "configuration_invalid",
        "The bot MCP endpoint could not be built.",
      ),
    ),
  );

type RoleHandlers = Readonly<
  Record<BotRole, Effect.Success<ReturnType<typeof makeRoleHandler>>>
>;

const answerOf = (
  response: HttpServerResponse.HttpServerResponse,
): Effect.Effect<BotMcpAnswer, NodeRuntimeError> => {
  const { body, headers, status } = response;
  if (body._tag !== "Uint8Array" && body._tag !== "Empty")
    return Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The bot MCP endpoint answers one complete message, never a stream.",
      ),
    );
  return Effect.succeed({
    body: body._tag === "Empty" ? new Uint8Array() : body.body,
    ...(body._tag === "Uint8Array" && body.contentType !== undefined
      ? { contentType: body.contentType }
      : {}),
    headers: Object.fromEntries(
      Object.entries(headers).filter(
        ([name]) => name !== "content-length" && name !== "content-type",
      ),
    ),
    status,
  });
};

const refused = (message: string) =>
  makeNodeRuntimeError("frame_invalid", message);

const isSingleCall = (message: unknown) =>
  !Array.isArray(message) &&
  !(
    Predicate.hasProperty(message, "method") &&
    message.method === SUBSCRIPTION_METHOD
  );

/**
 * A call is one JSON-RPC message with one answer. A batch and a long-lived
 * subscription fail before any handler runs, so a bot holds no stream open on
 * the Node.
 */
const requireSingleCall = ({ body, method }: BotMcpCall) =>
  method === "POST"
    ? decodeMessage(new TextDecoder().decode(body)).pipe(
        Effect.mapError(() =>
          refused("The MCP request body must be one JSON message."),
        ),
        Effect.filterOrFail(isSingleCall, () =>
          refused("A bot sends one MCP message per request, with no stream."),
        ),
        Effect.asVoid,
      )
    : Effect.void;

const webRequestOf = ({ body, headers, method }: BotMcpCall) =>
  HttpServerRequest.fromWeb(
    new Request(`http://node.invalid${NODE_API_MCP_PATH}`, {
      body: method === "POST" ? body : undefined,
      headers,
      method,
    }),
  );

const serveCall = (
  handlers: RoleHandlers,
  caller: BotCaller,
  call: BotMcpCall,
) =>
  requireSingleCall(call).pipe(
    Effect.andThen(() =>
      handlers[caller.role].pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          webRequestOf(call),
        ),
        Effect.provideService(CurrentBot, caller),
        Effect.scoped,
        Effect.mapError(() =>
          makeNodeRuntimeError(
            "transport_failed",
            "The bot MCP request could not be served.",
          ),
        ),
      ),
    ),
    Effect.flatMap(answerOf),
    Effect.annotateLogs({
      botPrincipalId: caller.principalId,
      botRole: caller.role,
    }),
  );

/**
 * The remote MCP endpoint for bot principals (B3). Every call authenticates
 * its own token, so a token revoked between two calls fails the next one and
 * no call reads another call's bot. A tool that reads runs as the Node's
 * operator through `delegate`. A tool that would change something answers with
 * a confirmation request for a person and runs nothing.
 */
export const makeBotMcp = Effect.fn("BotMcp.make")(function* (
  input: BotMcpInput,
) {
  const handlers: RoleHandlers = {
    operator: yield* makeRoleHandler(input, "operator"),
    reader: yield* makeRoleHandler(input, "reader"),
  };
  return {
    authenticate: input.resolve,
    serve: (caller, call) => serveCall(handlers, caller, call),
  } satisfies BotMcpEndpoint;
});
