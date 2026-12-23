import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, SynchronizedRef } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  ADMIN_MONITOR_ASSETS,
  type AdminMonitorAsset,
} from "../assets/index.js";

import {
  type AdminMonitorRouteContext,
  methodNotAllowed,
  type RouteRequest,
} from "./context.js";
import { handleEvents, handleLogout, handleSnapshot } from "./endpoints.js";
import {
  failRequest,
  headerValues,
  requireNoBody,
  send,
  sendError,
  setSecurityHeaders,
  validateCommonRequest,
  validateSameOriginPost,
} from "./http.js";
import type { AdminMonitorRoute } from "./listener.js";
import {
  type AdminMonitorPolicy,
  type BootstrapAuthority,
  digest,
  type Listener,
  type MonitorState,
  token,
  TOKEN_LENGTH,
} from "./model.js";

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

export type { AdminMonitorRouteContext } from "./context.js";
