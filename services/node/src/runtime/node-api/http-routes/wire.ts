import type { IncomingMessage, ServerResponse } from "node:http";

import {
  MAX_NODE_API_BODY_BYTES,
  NODE_API_HTTP_METHOD,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_JSON_CONTENT_TYPE,
  NODE_API_OPERATION_PATH,
} from "@maiaos/protocol";
import { INVOCATION_ATTACHMENT_CREDENTIAL_BYTES } from "@maiaos/protocol/invocation-context-candidate";
import { Effect } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";
import {
  hasSafeHeaders,
  readNodeApiHttpBody,
  singleHeader,
  writeNodeApiHttpBody,
} from "../http/index.js";
import {
  invalidFrame,
  localNodeErrorResponse,
  type LocalNodeRequestExecutor,
  statusCode,
} from "../request/index.js";

import type { ListenerBind } from "./context.js";

const BEARER_PREFIX = "Bearer ";

// Preserve a leading BOM for JSON rejection; never replace malformed bytes.
const bodyDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const hasNoBrowserAuthority = (request: IncomingMessage): boolean =>
  request.headers.origin === undefined &&
  request.headers.cookie === undefined &&
  request.headers["sec-fetch-site"] === undefined;

/** The socket's local address and the Host both name the listener's address, with the port of the socket that took the request, so each listener refuses the other's authority. */
export const hasExpectedAuthority = (
  request: IncomingMessage,
  bind: ListenerBind,
): boolean => {
  const { localAddress, localPort } = request.socket;
  return (
    localAddress === bind.host &&
    localPort !== undefined &&
    singleHeader(request, "host") === `${bind.host}:${String(localPort)}`
  );
};

export const hasJsonContentType = (request: IncomingMessage): boolean =>
  singleHeader(request, "content-type") === NODE_API_JSON_CONTENT_TYPE;

export const bearerToken = (request: IncomingMessage): string | undefined => {
  const value = singleHeader(request, "authorization");
  return value?.startsWith(BEARER_PREFIX)
    ? value.slice(BEARER_PREFIX.length)
    : undefined;
};

const invocationCredential = (
  request: IncomingMessage,
): Uint8Array | undefined => {
  // Absence is optional; ambiguity must not discard an attachment restriction.
  if (
    request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] === undefined
  )
    return;
  const encoded = singleHeader(request, NODE_API_INVOCATION_CREDENTIAL_HEADER);
  if (encoded === undefined) {
    throw makeNodeRuntimeError(
      "authentication_failed",
      "The Node API Invocation attachment must occur exactly once.",
    );
  }
  const bytes = Buffer.from(encoded, "base64url");
  if (
    bytes.byteLength !== INVOCATION_ATTACHMENT_CREDENTIAL_BYTES ||
    bytes.toString("base64url") !== encoded
  ) {
    bytes.fill(0);
    throw makeNodeRuntimeError(
      "authentication_failed",
      "The Node API Invocation attachment is invalid.",
    );
  }
  return bytes;
};

const encodeHttpResponse = (value: unknown) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "internal_error",
        "The Node API response could not be encoded.",
      ),
    try: () => JSON.stringify(value),
  }).pipe(
    Effect.filterOrFail(
      (body) => Buffer.byteLength(body, "utf8") <= MAX_NODE_API_BODY_BYTES,
      () =>
        makeNodeRuntimeError(
          "frame_too_large",
          "The Node API response exceeds its body limit.",
        ),
    ),
  );

export const writeJson = Effect.fn("NodeApiServer.writeJson")(function* (
  response: ServerResponse,
  value: unknown,
  status: number,
) {
  const body = yield* encodeHttpResponse(value);
  yield* Effect.sync(() => {
    response.statusCode = status;
    // Close unary responses so idle sockets cannot exhaust connection capacity.
    response.shouldKeepAlive = false;
    response.setHeader("cache-control", "no-store");
    response.setHeader("content-length", Buffer.byteLength(body, "utf8"));
    response.setHeader("content-type", NODE_API_JSON_CONTENT_TYPE);
    response.setHeader("cross-origin-resource-policy", "same-origin");
    response.setHeader("x-content-type-options", "nosniff");
  });
  yield* writeNodeApiHttpBody(response, body);
});

export const writeError = (
  response: ServerResponse,
  error: NodeRuntimeError,
  correlationId?: string,
) =>
  writeJson(
    response,
    localNodeErrorResponse(error, correlationId),
    statusCode(error.code),
  );

export const readJsonRequest = Effect.fn("NodeApiServer.readRequest")(
  function* (request: IncomingMessage) {
    const bytes = yield* readNodeApiHttpBody(request);
    return yield* Effect.try({
      catch: invalidFrame,
      try: () => JSON.parse(bodyDecoder.decode(bytes)) as unknown,
    });
  },
);

export const validateRequestHeaders = (
  request: IncomingMessage,
  bind: ListenerBind,
): Effect.Effect<void, NodeRuntimeError> => {
  if (!hasSafeHeaders(request)) {
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_too_large",
        "The Node API request headers exceed their limits.",
      ),
    );
  }
  if (!hasExpectedAuthority(request, bind)) {
    return Effect.fail(
      makeNodeRuntimeError(
        "authentication_failed",
        "The Node API Host authority is invalid.",
      ),
    );
  }
  if (!hasNoBrowserAuthority(request)) {
    return Effect.fail(
      makeNodeRuntimeError(
        "authentication_failed",
        "Browser-origin Node API requests are not admitted.",
      ),
    );
  }
  return Effect.void;
};

const validOperationRoute = (request: IncomingMessage): boolean =>
  request.method === NODE_API_HTTP_METHOD &&
  request.url === NODE_API_OPERATION_PATH &&
  hasJsonContentType(request);

export const requireOperationRoute = (request: IncomingMessage) =>
  validOperationRoute(request)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "The Node API operation route is invalid.",
        ),
      );

export const requireBearer = (
  request: IncomingMessage,
): Effect.Effect<string, NodeRuntimeError> => {
  const token = bearerToken(request);
  return token === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "Node API bearer authentication is required.",
        ),
      )
    : Effect.succeed(token);
};

export const readInvocationCredential = (request: IncomingMessage) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "authentication_failed",
        "The Node API Invocation attachment is invalid.",
      ),
    try: () => invocationCredential(request),
  });

export const outcomeStatus = (
  outcome: Effect.Success<ReturnType<LocalNodeRequestExecutor>>,
): number =>
  outcome.response.payload.ok
    ? 200
    : statusCode(
        outcome.response.payload.error.code as NodeRuntimeError["code"],
      );

/** Marks the logs and spans of a request with the listener that took it and its peer, so traces tell reach callers from local ones. */
export const withOrigin = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
  bind: ListenerBind,
  { socket }: IncomingMessage,
) => {
  const origin = {
    listener: bind.reach ? "reach" : "loopback",
    peer: socket.remoteAddress ?? "unknown",
  };
  return effect.pipe(Effect.annotateLogs(origin), Effect.annotateSpans(origin));
};
