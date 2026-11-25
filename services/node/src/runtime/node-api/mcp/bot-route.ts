import type { IncomingMessage, ServerResponse } from "node:http";

import {
  MAX_NODE_API_BODY_BYTES,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_PRINCIPAL_HEADER,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";
import { readNodeApiHttpBody, writeNodeApiHttpBody } from "../http/index.js";

import type { BotMcpAnswer, BotMcpEndpoint } from "./bot-mcp.js";

/** What the listener hands the MCP route for one request. */
export type BotMcpRoute = {
  /** Runs the work inside the listener's admission limit for ordinary calls. */
  readonly admit: <TValue>(
    work: Effect.Effect<TValue, NodeRuntimeError>,
  ) => Effect.Effect<TValue, NodeRuntimeError>;
  /** The bearer token of the request, absent when it carries none. */
  readonly bearer?: string;
  /** The endpoint the Node wires; a Node that wires none answers 404. */
  readonly endpoint?: BotMcpEndpoint;
  /** Whether the private-network listener took the request; it serves no MCP endpoint (D-230). */
  readonly reach: boolean;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
};

/** A bot's token stands alone: no Session credential, coordinator mark or Invocation attachment rides beside it. */
const botBearer = ({ bearer, request }: BotMcpRoute) =>
  bearer !== undefined &&
  request.headersDistinct[NODE_API_PRINCIPAL_HEADER] === undefined &&
  request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] === undefined
    ? Effect.succeed(bearer)
    : Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "The MCP endpoint takes a bot's bearer token and nothing else.",
        ),
      );

/** Every header but the bearer, so the token never enters the MCP stack. */
const mcpHeaders = (request: IncomingMessage) =>
  Object.fromEntries(
    Object.entries(request.headers).filter(
      (header): header is [string, string] =>
        header[0] !== "authorization" && typeof header[1] === "string",
    ),
  );

const writeMcpAnswer = (response: ServerResponse, answer: BotMcpAnswer) =>
  answer.body.byteLength > MAX_NODE_API_BODY_BYTES
    ? Effect.fail(
        makeNodeRuntimeError(
          "frame_too_large",
          "The MCP answer exceeds the Node API body limit.",
        ),
      )
    : Effect.sync(() => {
        response.statusCode = answer.status;
        // Close unary responses so idle sockets cannot exhaust connection capacity.
        response.shouldKeepAlive = false;
        Object.entries(answer.headers).forEach(([name, value]) => {
          response.setHeader(name, value);
        });
        response.setHeader("cache-control", "no-store");
        response.setHeader("content-length", answer.body.byteLength);
        if (answer.contentType !== undefined)
          response.setHeader("content-type", answer.contentType);
        response.setHeader("cross-origin-resource-policy", "same-origin");
        response.setHeader("x-content-type-options", "nosniff");
      }).pipe(Effect.andThen(writeNodeApiHttpBody(response, answer.body)));

/**
 * One MCP call from a bot principal, on the loopback listener alone (D-230:
 * the private-network listener serves the operator's bearer and nothing else).
 * The route checks the token against the store on every call, before it
 * reads the body.
 */
export const executeBotMcp = Effect.fn("NodeApiServer.executeBotMcp")(
  function* (route: BotMcpRoute) {
    const { endpoint, reach, request, response } = route;
    if (reach || endpoint === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          "This listener serves no MCP endpoint.",
        ),
      );
    const caller = yield* botBearer(route).pipe(
      Effect.flatMap(endpoint.authenticate),
    );
    yield* route.admit(
      Effect.gen(function* () {
        const answer = yield* endpoint.serve(caller, {
          body: yield* readNodeApiHttpBody(request),
          headers: mcpHeaders(request),
          method: request.method ?? "",
        });
        yield* writeMcpAnswer(response, answer);
      }),
    );
  },
);
