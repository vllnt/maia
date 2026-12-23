import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Socket } from "node:net";

import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { send, setSecurityHeaders } from "./http.js";
import {
  type AdminMonitorPolicy,
  type Listener,
  MAX_HEADER_BYTES,
  MAX_HEADER_COUNT,
  token,
} from "./model.js";

export type AdminMonitorRoute = (
  listener: Listener,
  request: IncomingMessage,
  response: ServerResponse,
) => Effect.Effect<void>;

export type AdminMonitorFork = (effect: Effect.Effect<unknown>) => unknown;

type ListenerHolder = { listener?: Listener };

const serveRequest = (
  holder: ListenerHolder,
  input: {
    readonly request: IncomingMessage;
    readonly response: ServerResponse;
    readonly route: AdminMonitorRoute;
    readonly runFork: AdminMonitorFork;
  },
): void => {
  const listener = holder.listener;
  if (listener === undefined) {
    setSecurityHeaders(input.response);
    send(input.response, {
      body: JSON.stringify({ error: "unavailable" }),
      status: 503,
    });
    return;
  }
  input.runFork(input.route(listener, input.request, input.response));
};

const configureServer = (
  server: Server,
  policy: AdminMonitorPolicy,
  sockets: Set<Socket>,
): void => {
  server.maxConnections = policy.maximumConnections;
  server.maxHeadersCount = MAX_HEADER_COUNT;
  server.maxRequestsPerSocket = 32;
  server.headersTimeout = policy.requestTimeoutMs;
  server.keepAliveTimeout = 1000;
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.once("close", () => sockets.delete(socket));
  });
};

const validateBoundAddress = (
  server: Server,
): Effect.Effect<number, NodeRuntimeError> => {
  const address = server.address();
  if (
    address !== null &&
    typeof address !== "string" &&
    address.address === "127.0.0.1"
  ) {
    return Effect.succeed(address.port);
  }
  server.close();
  return Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      "The admin monitor listener did not bind exact IPv4 loopback.",
    ),
  );
};

const listenLoopback = (
  server: Server,
): Effect.Effect<number, NodeRuntimeError> =>
  Effect.callback<number, NodeRuntimeError>((resume) => {
    const onError = (): void => {
      resume(
        Effect.fail(
          makeNodeRuntimeError(
            "transport_failed",
            "The admin monitor loopback listener failed to start.",
          ),
        ),
      );
    };
    server.once("error", onError);
    server.listen({ exclusive: true, host: "127.0.0.1", port: 0 }, () => {
      server.off("error", onError);
      resume(validateBoundAddress(server));
    });
    return Effect.sync(() => server.close());
  });

const makeListener = (
  port: number,
  server: Server,
  sockets: Set<Socket>,
): Listener => ({
  generation: token(),
  origin: `http://127.0.0.1:${String(port)}`,
  port,
  server,
  sockets,
  streams: new Map(),
});

export const createListener = (
  runFork: AdminMonitorFork,
  route: AdminMonitorRoute,
  policy: AdminMonitorPolicy,
): Effect.Effect<Listener, NodeRuntimeError> =>
  Effect.gen(function* () {
    const holder: ListenerHolder = {};
    const server = createServer(
      {
        insecureHTTPParser: false,
        maxHeaderSize: MAX_HEADER_BYTES,
        requestTimeout: policy.requestTimeoutMs,
      },
      (request, response) => {
        serveRequest(holder, { request, response, route, runFork });
      },
    );
    const sockets = new Set<Socket>();
    configureServer(server, policy, sockets);
    const port = yield* listenLoopback(server);
    const listener = makeListener(port, server, sockets);
    holder.listener = listener;
    return listener;
  });

const destroyListenerSockets = (listener: Listener): void => {
  listener.sockets.forEach((socket) => {
    socket.destroy();
  });
  listener.server.closeAllConnections();
};

type CloseResume = (effect: Effect.Effect<undefined, NodeRuntimeError>) => void;

const listenerCloseResult = (
  error: Error | undefined,
): Effect.Effect<undefined, NodeRuntimeError> =>
  error === undefined
    ? Effect.undefined
    : Effect.fail(
        makeNodeRuntimeError(
          "resource_cleanup_failed",
          "The admin monitor listener did not close cleanly.",
        ),
      );

const armListenerClose = (
  listener: Listener,
  closeGraceMs: number,
  resume: CloseResume,
): (() => void) => {
  let completed = false;
  const finish = (effect: Effect.Effect<undefined, NodeRuntimeError>): void => {
    if (completed) return;
    completed = true;
    clearTimeout(timer);
    resume(effect);
  };
  const timer = setTimeout(() => {
    destroyListenerSockets(listener);
  }, closeGraceMs);
  listener.server.close((error?: Error) => {
    finish(listenerCloseResult(error));
  });
  listener.server.closeIdleConnections();
  return () => {
    clearTimeout(timer);
    destroyListenerSockets(listener);
  };
};

const waitForListenerClose = (
  listener: Listener,
  closeGraceMs: number,
): Effect.Effect<undefined, NodeRuntimeError> =>
  Effect.callback<undefined, NodeRuntimeError>((resume) =>
    Effect.sync(armListenerClose(listener, closeGraceMs, resume)),
  );

export const closeListener = (
  listener: Listener,
  closeGraceMs: number,
): Effect.Effect<void, NodeRuntimeError> => {
  listener.streams.forEach((_, response) => {
    response.end();
  });
  listener.streams.clear();
  return waitForListenerClose(listener, closeGraceMs).pipe(
    Effect.timeoutOrElse({
      duration: closeGraceMs + 500,
      orElse: () =>
        Effect.sync(() => {
          destroyListenerSockets(listener);
        }).pipe(
          Effect.andThen(
            Effect.fail(
              makeNodeRuntimeError(
                "resource_cleanup_failed",
                "The admin monitor listener cleanup outcome is unknown.",
              ),
            ),
          ),
        ),
    }),
    Effect.asVoid,
  );
};
