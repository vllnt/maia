import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, Option, type Semaphore, SynchronizedRef } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../runtime/errors/index.js";

import { ADMIN_MONITOR_ASSETS, type AdminMonitorAsset } from "./assets.js";
import {
  authenticateSession,
  failRequest,
  headerValues,
  readBoundedBody,
  requireNoBody,
  send,
  sendError,
  setSecurityHeaders,
  validateCommonRequest,
  validateSameOriginPost,
} from "./http.js";
import type { AdminMonitorFork, AdminMonitorRoute } from "./listener.js";
import {
  type AdminMonitorPolicy,
  type BootstrapAuthority,
  digest,
  type Listener,
  type MonitorState,
  token,
  TOKEN_LENGTH,
} from "./model.js";
import {
  ADMIN_MONITOR_MAX_REQUEST_BYTES,
  type AdminMonitorSnapshotReader,
  decodeAdminMonitorSnapshotRequest,
  encodeAdminMonitorSnapshot,
} from "./projection.js";

export type AdminMonitorRouteContext = {
  readonly policy: AdminMonitorPolicy;
  readonly readSnapshot: AdminMonitorSnapshotReader;
  readonly runFork: AdminMonitorFork;
  readonly snapshotPermits: Semaphore.Semaphore;
  readonly state: SynchronizedRef.SynchronizedRef<MonitorState>;
};

type RouteRequest = {
  readonly listener: Listener;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
};

const methodNotAllowed = (response: ServerResponse, allow: string): void => {
  response.setHeader("Allow", allow);
  send(response, {
    body: JSON.stringify({ error: "method_not_allowed" }),
    status: 405,
  });
};

const routeAsset = (
  request: IncomingMessage,
  response: ServerResponse,
  asset: AdminMonitorAsset,
): void => {
  const method = request.method ?? "";
  if (method !== "GET" && method !== "HEAD") {
    methodNotAllowed(response, "GET, HEAD");
    return;
  }
  setSecurityHeaders(response, true);
  send(response, {
    body: method === "HEAD" ? "" : asset.body,
    contentType: asset.contentType,
    status: 200,
  });
};

const readBearerToken = (request: IncomingMessage): string | undefined => {
  const authorization = headerValues(request, "authorization")[0];
  const raw = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : undefined;
  return raw?.length === TOKEN_LENGTH && /^[\w-]+$/.test(raw) ? raw : undefined;
};

type BootstrapExchange = {
  readonly listener: Listener;
  readonly now: number;
  readonly policy: AdminMonitorPolicy;
  readonly sessionValue: string;
  readonly suppliedDigest: Buffer;
};

const rejectBootstrap = (): Effect.Effect<never, NodeRuntimeError> =>
  Effect.fail(
    failRequest("authentication_failed", "Bootstrap authentication failed."),
  );

const bootstrapIsInvalid = (
  current: MonitorState,
  input: BootstrapExchange,
  bootstrap: BootstrapAuthority,
): boolean => {
  return (
    current.closed ||
    current.listener !== input.listener ||
    bootstrap.expiresAt <= input.now ||
    bootstrap.digest.byteLength !== input.suppliedDigest.byteLength ||
    !timingSafeEqual(bootstrap.digest, input.suppliedDigest)
  );
};

const registerBrowserSession = (
  current: MonitorState,
  input: BootstrapExchange,
): void => {
  current.sessions.set(digest(input.sessionValue).toString("hex"), {
    absoluteExpiresAt: input.now + input.policy.sessionAbsoluteTtlMs,
    lastUsedAt: input.now,
    listenerGeneration: input.listener.generation,
    listenerPort: input.listener.port,
    sseActive: false,
  });
};

const exchangeBootstrapAuthority = (
  current: MonitorState,
  input: BootstrapExchange,
): Effect.Effect<readonly [undefined, MonitorState], NodeRuntimeError> => {
  const bootstrap = current.bootstrap;
  if (
    bootstrap === undefined ||
    bootstrapIsInvalid(current, input, bootstrap)
  ) {
    if (bootstrap !== undefined && bootstrap.expiresAt <= input.now) {
      bootstrap.digest.fill(0);
      current.bootstrap = undefined;
    }
    return rejectBootstrap();
  }
  if (current.sessions.size >= input.policy.maximumSessions) {
    return Effect.fail(
      failRequest("saturated", "The browser session limit is reached."),
    );
  }
  bootstrap.digest.fill(0);
  current.bootstrap = undefined;
  registerBrowserSession(current, input);
  return Effect.succeed([undefined, current] as const);
};

const handleBootstrap = Effect.fn("AdminMonitor.handleBootstrap")(function* (
  context: AdminMonitorRouteContext,
  input: RouteRequest,
) {
  if (input.request.method !== "POST") {
    methodNotAllowed(input.response, "POST");
    return;
  }
  yield* validateSameOriginPost(input.request, input.listener);
  yield* requireNoBody(input.request);
  const raw = readBearerToken(input.request);
  if (raw === undefined) return yield* rejectBootstrap();
  const exchange: BootstrapExchange = {
    listener: input.listener,
    now: Date.now(),
    policy: context.policy,
    sessionValue: token(),
    suppliedDigest: digest(raw),
  };
  yield* SynchronizedRef.modifyEffect(context.state, (current) =>
    exchangeBootstrapAuthority(current, exchange),
  );
  send(input.response, {
    body: JSON.stringify({ token: exchange.sessionValue }),
    status: 200,
  });
});

const validateSnapshotHeaders = (request: IncomingMessage): void => {
  const contentType = headerValues(request, "content-type");
  if (contentType.length !== 1 || contentType[0] !== "application/json") {
    throw failRequest("frame_invalid", "Snapshot content type is invalid.");
  }
  const contentLength = headerValues(request, "content-length")[0];
  if (
    contentLength !== undefined &&
    (!/^\d+$/.test(contentLength) ||
      Number(contentLength) > ADMIN_MONITOR_MAX_REQUEST_BYTES)
  ) {
    throw failRequest("frame_too_large", "The request body is too large.");
  }
};

const decodeSnapshotRequest = (body: Uint8Array) =>
  Effect.try({
    catch: (cause) =>
      cause instanceof NodeRuntimeError
        ? cause
        : makeNodeRuntimeError("frame_invalid", "Snapshot request is invalid."),
    try: () => decodeAdminMonitorSnapshotRequest(body),
  });

const snapshotDeadline = (): Effect.Effect<never, NodeRuntimeError> =>
  Effect.fail(
    makeNodeRuntimeError(
      "deadline_exceeded",
      "The admin monitor snapshot deadline elapsed.",
      true,
    ),
  );

const requireSnapshotCapacity = Option.match({
  onNone: () =>
    Effect.fail(failRequest("saturated", "Snapshot capacity is exhausted.")),
  onSome: Effect.succeed,
});

const readSnapshot = (
  context: AdminMonitorRouteContext,
  selection: Record<string, never>,
): Effect.Effect<unknown, NodeRuntimeError> =>
  context.snapshotPermits
    .withPermitsIfAvailable(1)(
      context.readSnapshot(selection).pipe(
        Effect.timeoutOrElse({
          duration: context.policy.snapshotTimeoutMs,
          orElse: snapshotDeadline,
        }),
      ),
    )
    .pipe(Effect.flatMap(requireSnapshotCapacity));

const encodeSnapshot = (projection: unknown) =>
  Effect.try({
    catch: (cause) =>
      cause instanceof NodeRuntimeError
        ? cause
        : makeNodeRuntimeError("internal_error", "Snapshot encoding failed."),
    try: () => encodeAdminMonitorSnapshot(projection),
  });

const handleSnapshot = Effect.fn("AdminMonitor.handleSnapshot")(function* (
  context: AdminMonitorRouteContext,
  input: RouteRequest,
) {
  if (input.request.method !== "POST") {
    methodNotAllowed(input.response, "POST");
    return;
  }
  yield* validateSameOriginPost(input.request, input.listener);
  yield* authenticateSession(context.state, input.request, {
    listener: input.listener,
    sessionIdleTtlMs: context.policy.sessionIdleTtlMs,
  });
  yield* Effect.try({
    catch: (cause) => cause as NodeRuntimeError,
    try: () => {
      validateSnapshotHeaders(input.request);
    },
  });
  const body = yield* readBoundedBody(input.request);
  const selection = yield* decodeSnapshotRequest(body);
  const projection = yield* readSnapshot(context, selection);
  send(input.response, {
    body: yield* encodeSnapshot(projection),
    status: 200,
  });
});

const cleanupStream = (
  context: AdminMonitorRouteContext,
  input: {
    readonly listener: Listener;
    readonly response: ServerResponse;
    readonly sessionKey: string;
  },
) =>
  SynchronizedRef.updateEffect(context.state, (current) =>
    Effect.sync(() => {
      input.listener.streams.delete(input.response);
      const session = current.sessions.get(input.sessionKey);
      if (session !== undefined) {
        current.sessions.set(input.sessionKey, {
          ...session,
          sseActive: false,
        });
      }
      return current;
    }),
  );

const streamRefreshTick = Effect.fn("AdminMonitor.streamRefreshTick")(
  function* (
    context: AdminMonitorRouteContext,
    input: {
      readonly listener: Listener;
      readonly response: ServerResponse;
      readonly sessionKey: string;
    },
  ) {
    if (input.response.destroyed || input.response.writableEnded) return false;
    if (!input.response.write("event: refresh\ndata: {}\n\n")) {
      input.response.end();
      return false;
    }
    yield* Effect.sleep(context.policy.refreshIntervalMs);
    const live = yield* SynchronizedRef.get(context.state);
    const active =
      !live.closed &&
      live.listener === input.listener &&
      live.sessions.has(input.sessionKey);
    if (!active) input.response.end();
    return active;
  },
);

const streamRefresh = (
  context: AdminMonitorRouteContext,
  input: {
    readonly listener: Listener;
    readonly response: ServerResponse;
    readonly sessionKey: string;
  },
): Effect.Effect<void> =>
  streamRefreshTick(context, input).pipe(
    Effect.repeat({ while: (active) => active }),
    Effect.asVoid,
    Effect.ensuring(cleanupStream(context, input)),
  );

const admitStream = (
  context: AdminMonitorRouteContext,
  input: {
    readonly listener: Listener;
    readonly response: ServerResponse;
    readonly sessionKey: string;
  },
) =>
  SynchronizedRef.modifyEffect(context.state, (current) =>
    Effect.suspend(() => {
      const session = current.sessions.get(input.sessionKey);
      if (session === undefined || session.sseActive) {
        return Effect.fail(
          failRequest("saturated", "The session stream limit is reached."),
        );
      }
      current.sessions.set(input.sessionKey, { ...session, sseActive: true });
      input.listener.streams.set(input.response, input.sessionKey);
      return Effect.succeed([undefined, current] as const);
    }),
  );

const startEventStream = (
  context: AdminMonitorRouteContext,
  input: {
    readonly listener: Listener;
    readonly request: IncomingMessage;
    readonly response: ServerResponse;
    readonly sessionKey: string;
  },
): void => {
  input.response.setHeader("Cache-Control", "no-store");
  input.response.setHeader("Connection", "keep-alive");
  input.response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  input.response.setHeader("X-Accel-Buffering", "no");
  input.response.writeHead(200);
  input.request.once("close", () => {
    input.response.end();
  });
  context.runFork(streamRefresh(context, input));
};

const handleEvents = Effect.fn("AdminMonitor.handleEvents")(function* (
  context: AdminMonitorRouteContext,
  routeRequest: RouteRequest,
) {
  if (routeRequest.request.method !== "GET") {
    methodNotAllowed(routeRequest.response, "GET");
    return;
  }
  const sessionKey = yield* authenticateSession(
    context.state,
    routeRequest.request,
    {
      listener: routeRequest.listener,
      sessionIdleTtlMs: context.policy.sessionIdleTtlMs,
    },
  );
  const input = { ...routeRequest, sessionKey };
  yield* admitStream(context, input);
  startEventStream(context, input);
});

const revokeSession = (
  context: AdminMonitorRouteContext,
  listener: Listener,
  sessionKey: string,
) =>
  SynchronizedRef.modifyEffect(context.state, (current) =>
    Effect.sync(() => {
      current.sessions.delete(sessionKey);
      const matching = [...listener.streams.entries()]
        .filter(([, key]) => key === sessionKey)
        .map(([stream]) => stream);
      return [matching, current] as const;
    }),
  );

const handleLogout = Effect.fn("AdminMonitor.handleLogout")(function* (
  context: AdminMonitorRouteContext,
  input: RouteRequest,
) {
  if (input.request.method !== "POST") {
    methodNotAllowed(input.response, "POST");
    return;
  }
  yield* validateSameOriginPost(input.request, input.listener);
  yield* requireNoBody(input.request);
  const sessionKey = yield* authenticateSession(context.state, input.request, {
    listener: input.listener,
    sessionIdleTtlMs: context.policy.sessionIdleTtlMs,
  });
  const streams = yield* revokeSession(context, input.listener, sessionKey);
  streams.forEach((stream) => {
    stream.end();
  });
  send(input.response, { body: "", status: 204 });
});

const dispatchRoute = Effect.fn("AdminMonitor.dispatchRoute")(function* (
  context: AdminMonitorRouteContext,
  input: RouteRequest,
) {
  setSecurityHeaders(input.response);
  const path = input.request.url ?? "";
  const asset = ADMIN_MONITOR_ASSETS.get(path);
  if (asset !== undefined) {
    routeAsset(input.request, input.response, asset);
    return;
  }
  if (path === "/api/v1/bootstrap") {
    return yield* handleBootstrap(context, input);
  }
  if (path === "/api/v1/snapshot") {
    return yield* handleSnapshot(context, input);
  }
  if (path === "/api/v1/events") {
    return yield* handleEvents(context, input);
  }
  if (path === "/api/v1/logout") {
    return yield* handleLogout(context, input);
  }
  send(input.response, {
    body: JSON.stringify({ error: "not_found" }),
    status: 404,
  });
});

const admitRequest = (context: AdminMonitorRouteContext, listener: Listener) =>
  SynchronizedRef.modifyEffect(context.state, (current) =>
    Effect.suspend(() => {
      if (
        current.closed ||
        current.listener !== listener ||
        current.activeRequests >= context.policy.maximumConnections
      ) {
        return Effect.fail(
          failRequest("saturated", "The admin monitor is unavailable."),
        );
      }
      current.activeRequests += 1;
      current.idleSince = undefined;
      return Effect.succeed([undefined, current] as const);
    }),
  );

const endRequest = (context: AdminMonitorRouteContext, listener: Listener) =>
  SynchronizedRef.updateEffect(context.state, (current) =>
    Effect.sync(() => {
      if (current.listener === listener && current.activeRequests > 0) {
        current.activeRequests -= 1;
      }
      return current;
    }),
  );

const handleRequest = Effect.fn("AdminMonitor.handleRequest")(function* (
  context: AdminMonitorRouteContext,
  input: RouteRequest,
) {
  yield* validateCommonRequest(input.request, input.listener);
  yield* admitRequest(context, input.listener);
  yield* dispatchRoute(context, input).pipe(
    Effect.ensuring(endRequest(context, input.listener)),
  );
});

export const makeAdminMonitorRoute = (
  context: AdminMonitorRouteContext,
): AdminMonitorRoute =>
  Effect.fn("AdminMonitor.route")(function* (listener, request, response) {
    yield* handleRequest(context, { listener, request, response }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          sendError(response, error);
        }),
      ),
      Effect.catchCause(() =>
        Effect.sync(() => {
          sendError(
            response,
            makeNodeRuntimeError(
              "internal_error",
              "The monitor request failed.",
            ),
          );
        }),
      ),
    );
  });
