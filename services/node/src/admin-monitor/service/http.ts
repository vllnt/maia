import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, SynchronizedRef } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { ADMIN_MONITOR_MAX_REQUEST_BYTES } from "../application-projection/index.js";
import { ADMIN_MONITOR_CONTENT_SECURITY_POLICY } from "../assets/index.js";

import {
  digest,
  type Listener,
  MAX_BODY_CHUNKS,
  MAX_HEADER_BYTES,
  MAX_HEADER_COUNT,
  MAX_URL_BYTES,
  type MonitorState,
  TOKEN_LENGTH,
} from "./model.js";

export const failRequest = (
  code:
    "authentication_failed" | "frame_invalid" | "frame_too_large" | "saturated",
  message: string,
): NodeRuntimeError => makeNodeRuntimeError(code, message);

export const headerValues = (
  request: IncomingMessage,
  name: string,
): string[] =>
  Array.from(
    { length: request.rawHeaders.length / 2 },
    (_, index) => index * 2,
  ).flatMap((index) => {
    const value = request.rawHeaders[index + 1];
    return request.rawHeaders[index]?.toLowerCase() === name &&
      value !== undefined
      ? [value]
      : [];
  });

export const setSecurityHeaders = (
  response: ServerResponse,
  staticAsset = false,
): void => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  if (staticAsset) {
    response.setHeader(
      "Content-Security-Policy",
      ADMIN_MONITOR_CONTENT_SECURITY_POLICY,
    );
  }
};

export const send = (
  response: ServerResponse,
  options: {
    readonly body: string;
    readonly contentType?: string;
    readonly status: number;
  },
): void => {
  if (response.destroyed || response.writableEnded) return;
  response.setHeader("Content-Length", Buffer.byteLength(options.body, "utf8"));
  response.setHeader(
    "Content-Type",
    options.contentType ?? "application/json; charset=utf-8",
  );
  response.writeHead(options.status);
  response.end(options.body);
};

const statusForError = (error: NodeRuntimeError): number =>
  new Map<NodeRuntimeError["code"], number>([
    ["authentication_failed", 401],
    ["deadline_exceeded", 504],
    ["frame_invalid", 400],
    ["frame_too_large", 413],
    ["saturated", 429],
  ]).get(error.code) ?? 500;

export const sendError = (
  response: ServerResponse,
  error: NodeRuntimeError,
): void => {
  send(response, {
    body: JSON.stringify({ error: error.code }),
    status: statusForError(error),
  });
};

const validateHeaderBounds = (request: IncomingMessage): void => {
  const headerBytes = request.rawHeaders.reduce(
    (sum, value) => sum + Buffer.byteLength(value, "latin1"),
    0,
  );
  if (headerBytes > MAX_HEADER_BYTES) {
    throw failRequest("frame_too_large", "Request headers are too large.");
  }
  if (request.rawHeaders.length / 2 > MAX_HEADER_COUNT) {
    throw failRequest("frame_too_large", "There are too many request headers.");
  }
};

const validateRequestTarget = (request: IncomingMessage): void => {
  const url = request.url;
  if (url === undefined || Buffer.byteLength(url, "utf8") > MAX_URL_BYTES) {
    throw failRequest("frame_too_large", "The request target is too large.");
  }
  if (!url.startsWith("/") || url.startsWith("//") || url.includes("?")) {
    throw failRequest("frame_invalid", "The request target is invalid.");
  }
};

const validateAuthorityHeaders = (
  request: IncomingMessage,
  listener: Listener,
): void => {
  const hosts = headerValues(request, "host");
  if (hosts.length !== 1 || hosts[0] !== `127.0.0.1:${String(listener.port)}`) {
    throw failRequest("authentication_failed", "Host validation failed.");
  }
  const duplicated = [
    "authorization",
    "content-length",
    "content-type",
    "cookie",
    "origin",
    "transfer-encoding",
  ].find((name) => headerValues(request, name).length > 1);
  if (duplicated !== undefined) {
    throw failRequest("frame_invalid", `Duplicate ${duplicated} header.`);
  }
};

const validateBodyFraming = (request: IncomingMessage): void => {
  if (
    headerValues(request, "content-length").length === 1 &&
    headerValues(request, "transfer-encoding").length === 1
  ) {
    throw failRequest(
      "frame_invalid",
      "Content-Length and Transfer-Encoding cannot be combined.",
    );
  }
};

const invalidRequest = (cause: unknown): NodeRuntimeError =>
  cause instanceof NodeRuntimeError
    ? cause
    : makeNodeRuntimeError("frame_invalid", "The HTTP request is invalid.");

export const validateCommonRequest = (
  request: IncomingMessage,
  listener: Listener,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.try({
    catch: invalidRequest,
    try: () => {
      validateHeaderBounds(request);
      validateRequestTarget(request);
      validateAuthorityHeaders(request, listener);
      validateBodyFraming(request);
    },
  });

export const validateSameOriginPost = (
  request: IncomingMessage,
  listener: Listener,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.try({
    catch: invalidRequest,
    try: () => {
      const origins = headerValues(request, "origin");
      if (origins.length !== 1 || origins[0] !== listener.origin) {
        throw failRequest("authentication_failed", "Origin validation failed.");
      }
      const fetchSite = headerValues(request, "sec-fetch-site");
      if (
        fetchSite.length > 1 ||
        (fetchSite[0] !== undefined && fetchSite[0] !== "same-origin")
      ) {
        throw failRequest(
          "authentication_failed",
          "Fetch metadata validation failed.",
        );
      }
    },
  });

export const requireNoBody = (
  request: IncomingMessage,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.try({
    catch: invalidRequest,
    try: () => {
      const contentLength = headerValues(request, "content-length");
      if (
        (contentLength.length === 1 && contentLength[0] !== "0") ||
        headerValues(request, "transfer-encoding").length > 0
      ) {
        throw failRequest(
          "frame_invalid",
          "This route accepts no request body.",
        );
      }
    },
  });

type BodyReadHandlers = {
  readonly onAborted: () => void;
  readonly onData: (chunk: Buffer) => void;
  readonly onEnd: () => void;
  readonly onError: () => void;
};

type BodyReadState = {
  byteCount: number;
  chunkCount: number;
  readonly chunks: Buffer[];
  handlers?: BodyReadHandlers;
  readonly reject: (error: NodeRuntimeError) => void;
  readonly request: IncomingMessage;
  readonly resolve: (body: Uint8Array) => void;
};

const detachBodyHandlers = (state: BodyReadState): void => {
  const handlers = state.handlers;
  if (handlers === undefined) return;
  state.request.off("data", handlers.onData);
  state.request.off("end", handlers.onEnd);
  state.request.off("error", handlers.onError);
  state.request.off("aborted", handlers.onAborted);
};

const rejectBody = (state: BodyReadState, error: NodeRuntimeError): void => {
  detachBodyHandlers(state);
  state.reject(error);
};

const acceptBodyChunk = (state: BodyReadState, chunk: Buffer): void => {
  state.chunkCount += 1;
  state.byteCount += chunk.byteLength;
  if (
    state.byteCount > ADMIN_MONITOR_MAX_REQUEST_BYTES ||
    state.chunkCount > MAX_BODY_CHUNKS
  ) {
    state.request.destroy();
    rejectBody(
      state,
      failRequest("frame_too_large", "The request body is too large."),
    );
    return;
  }
  state.chunks.push(chunk);
};

const makeBodyReadHandlers = (state: BodyReadState): BodyReadHandlers => ({
  onAborted: () => {
    rejectBody(
      state,
      makeNodeRuntimeError("transport_failed", "The request body was aborted."),
    );
  },
  onData: (chunk) => {
    acceptBodyChunk(state, chunk);
  },
  onEnd: () => {
    detachBodyHandlers(state);
    state.resolve(Buffer.concat(state.chunks, state.byteCount));
  },
  onError: () => {
    rejectBody(
      state,
      makeNodeRuntimeError("transport_failed", "The request body failed."),
    );
  },
});

const collectBody = (
  request: IncomingMessage,
  settle: {
    readonly reject: (error: NodeRuntimeError) => void;
    readonly resolve: (body: Uint8Array) => void;
  },
): void => {
  const state: BodyReadState = {
    byteCount: 0,
    chunkCount: 0,
    chunks: [],
    reject: settle.reject,
    request,
    resolve: settle.resolve,
  };
  state.handlers = makeBodyReadHandlers(state);
  request.on("data", state.handlers.onData);
  request.once("end", state.handlers.onEnd);
  request.once("error", state.handlers.onError);
  request.once("aborted", state.handlers.onAborted);
};

export const readBoundedBody = (
  request: IncomingMessage,
): Effect.Effect<Uint8Array, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: (cause) =>
      cause instanceof NodeRuntimeError
        ? cause
        : makeNodeRuntimeError("transport_failed", "The request body failed."),
    try: () =>
      new Promise<Uint8Array>((resolve, reject) => {
        collectBody(request, { reject, resolve });
      }),
  });

const bearerTokenFromRequest = (
  request: IncomingMessage,
): string | undefined => {
  const authorization = headerValues(request, "authorization");
  const value = authorization.length === 1 ? authorization[0] : undefined;
  const raw = value?.startsWith("Bearer ") ? value.slice(7) : undefined;
  return raw?.length === TOKEN_LENGTH && /^[\w-]+$/.test(raw) ? raw : undefined;
};

type SessionAuthentication = {
  readonly key: string;
  readonly listener: Listener;
  readonly now: number;
  readonly sessionIdleTtlMs: number;
};

const authenticateCurrentSession = (
  current: MonitorState,
  input: SessionAuthentication,
): Effect.Effect<readonly [string, MonitorState], NodeRuntimeError> => {
  const session = current.sessions.get(input.key);
  if (
    current.closed ||
    current.listener !== input.listener ||
    session?.listenerGeneration !== input.listener.generation ||
    session?.listenerPort !== input.listener.port ||
    session?.absoluteExpiresAt <= input.now ||
    session.lastUsedAt + input.sessionIdleTtlMs <= input.now
  ) {
    if (session !== undefined) current.sessions.delete(input.key);
    return Effect.fail(
      failRequest("authentication_failed", "The browser session is invalid."),
    );
  }
  current.sessions.set(input.key, { ...session, lastUsedAt: input.now });
  current.idleSince = undefined;
  return Effect.succeed([input.key, current] as const);
};

export const authenticateSession = (
  state: SynchronizedRef.SynchronizedRef<MonitorState>,
  request: IncomingMessage,
  input: { readonly listener: Listener; readonly sessionIdleTtlMs: number },
): Effect.Effect<string, NodeRuntimeError> => {
  const raw = bearerTokenFromRequest(request);
  if (raw === undefined) {
    return Effect.fail(
      failRequest("authentication_failed", "A browser session is required."),
    );
  }
  const authentication: SessionAuthentication = {
    key: digest(raw).toString("hex"),
    listener: input.listener,
    now: Date.now(),
    sessionIdleTtlMs: input.sessionIdleTtlMs,
  };
  return SynchronizedRef.modifyEffect(state, (current) =>
    authenticateCurrentSession(current, authentication),
  );
};
