import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, Option, SynchronizedRef } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  ADMIN_MONITOR_MAX_REQUEST_BYTES,
  decodeAdminMonitorSnapshotRequest,
  encodeAdminMonitorSnapshot,
} from "../application-projection/index.js";

import {
  type AdminMonitorRouteContext,
  methodNotAllowed,
  type RouteRequest,
} from "./context.js";
import {
  authenticateSession,
  failRequest,
  headerValues,
  readBoundedBody,
  requireNoBody,
  send,
  validateSameOriginPost,
} from "./http.js";
import type { Listener } from "./model.js";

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

export const handleSnapshot = Effect.fn("AdminMonitor.handleSnapshot")(
  function* (context: AdminMonitorRouteContext, input: RouteRequest) {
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
  },
);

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

export const handleEvents = Effect.fn("AdminMonitor.handleEvents")(function* (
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

export const handleLogout = Effect.fn("AdminMonitor.handleLogout")(function* (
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
