import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";

import { type Cause, Data, Effect, Schedule } from "effect";

import type { Color } from "./colors.ts";
import {
  forward,
  isPanelPath,
  LOOPBACK,
  stopServer,
  trackConnections,
  tunnel,
  type Upgrade,
} from "./forward.ts";
import { acceptsConnections } from "./probe.ts";
import { readStateSync } from "./state.ts";

/** How long a `/panel/` request waits for a Node that is down before the proxy answers 503 (D-310). */
export const HOLD_MS = 30_000;

/** The most `/panel/` requests that wait for the Node at once: each holds a socket, and a flood must not starve the colours. */
export const MAX_HELD = 256;

/** How often a held request looks at the Node's port again. */
const POLL = "250 millis";

/**
 * Longer than the idle time that a front before the proxy keeps a connection
 * for, so the proxy never closes a connection the front is about to reuse.
 * Node's default of 5 s turns that race into a failed request.
 */
const KEEP_ALIVE_MS = 120_000;

/** Where the proxy sends each request, and how long it waits for a Node that is down. */
export type ProxyOptions = {
  readonly colorPorts: Readonly<Record<Color, number>>;
  readonly holdMs: number;
  readonly maxHeld: number;
  /** The Node's loopback port: fixed configuration, never discovered. */
  readonly nodePort: number;
  /** The port the proxy listens on, on the loopback address; 0 takes a free one. */
  readonly port: number;
  /** The file that names the live colour. */
  readonly statePath: string;
};

/** A running proxy: the port it listens on, and how to stop it. */
export type Proxy = {
  readonly close: Effect.Effect<void>;
  readonly port: number;
};

/** The proxy could not open its port. */
export class ProxyError extends Data.TaggedError("ProxyError")<{
  readonly message: string;
}> {}

/** The Node's loopback port takes no connection. */
class NodeDown extends Data.TaggedError("NodeDown") {}

/** No release is live yet: the state file names no colour. */
class NoRelease extends Data.TaggedError("NoRelease") {}

/** The options of a proxy and the count of requests that wait for the Node right now. */
type Running = {
  readonly held: { count: number };
  readonly options: ProxyOptions;
};

type Unavailable = Cause.TimeoutError | NodeDown | NoRelease;

/** Fails while the Node's port takes no connection. */
const nodeReachable = (port: number): Effect.Effect<void, NodeDown> =>
  acceptsConnections(port).pipe(
    Effect.filterOrFail(
      (accepts) => accepts,
      () => new NodeDown(),
    ),
    Effect.asVoid,
  );

/** Counts one more waiting request, or refuses it when the proxy already holds its limit. */
const admitHold = ({ held, options }: Running): Effect.Effect<void, NodeDown> =>
  Effect.suspend(() => {
    if (held.count >= options.maxHeld) return Effect.fail(new NodeDown());
    held.count += 1;
    return Effect.void;
  });

/**
 * Waits for the Node's port. A Node that is up answers at once. A Node that
 * is down holds the request, polling the port, for `holdMs`, so a Node
 * restart shows the browser a slow answer and not an error (D-310). A client
 * that gives up interrupts the wait.
 */
const reachNode = (running: Running) => {
  const { held, options } = running;
  return nodeReachable(options.nodePort).pipe(
    Effect.catch(() =>
      Effect.acquireUseRelease(
        admitHold(running),
        () =>
          nodeReachable(options.nodePort).pipe(
            Effect.retry(Schedule.spaced(POLL)),
            Effect.timeout(options.holdMs),
          ),
        () =>
          Effect.sync(() => {
            held.count -= 1;
          }),
      ),
    ),
  );
};

/**
 * The port that answers a request: `/panel/` goes to the Node, everything
 * else to the live colour. The proxy reads the live colour on every request,
 * so the first request after a swap's rename already goes to the new colour,
 * and each running request keeps the port it started with.
 */
const upstreamFor = (
  running: Running,
  url: string | undefined,
): Effect.Effect<number, Unavailable> => {
  if (isPanelPath(url)) {
    return reachNode(running).pipe(Effect.as(running.options.nodePort));
  }
  const state = readStateSync(running.options.statePath);
  return state === undefined
    ? Effect.fail(new NoRelease())
    : Effect.succeed(running.options.colorPorts[state.color]);
};

const unavailable = (response: ServerResponse) => {
  if (response.headersSent) response.destroy();
  else
    response
      .writeHead(503, ["cache-control", "no-store", "retry-after", "5"])
      .end();
};

const unavailableUpgrade = (socket: Duplex) => {
  socket.end(
    "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
  );
};

/** Runs `program`, and interrupts it when `connection` closes first: a client that gives up ends its own wait. */
const runUntilClosed = (
  program: Effect.Effect<void>,
  connection: { once: (event: "close", listener: () => void) => unknown },
) => {
  const fiber = Effect.runFork(program);
  connection.once("close", () => {
    fiber.interruptUnsafe();
  });
};

const serveRequest = (
  running: Running,
  request: IncomingMessage,
  response: ServerResponse,
) => {
  runUntilClosed(
    upstreamFor(running, request.url).pipe(
      Effect.match({
        onFailure: () => {
          unavailable(response);
        },
        onSuccess: (port) => {
          forward(request, response, port);
        },
      }),
    ),
    response,
  );
};

const serveUpgrade = (running: Running, upgrade: Upgrade) => {
  runUntilClosed(
    upstreamFor(running, upgrade.request.url).pipe(
      Effect.match({
        onFailure: () => {
          unavailableUpgrade(upgrade.socket);
        },
        onSuccess: (port) => {
          tunnel(upgrade, port);
        },
      }),
    ),
    upgrade.socket,
  );
};

/** The HTTP server of the proxy, not yet listening. */
const makeServer = (running: Running): Server => {
  const server = createServer((request, response) => {
    serveRequest(running, request, response);
  });
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  server.headersTimeout = KEEP_ALIVE_MS + 1000;
  server.on("upgrade", (request, socket, head) => {
    serveUpgrade(running, { head, request, socket });
  });
  return server;
};

/** Opens the server's port and gives the port it got. Interrupting the wait closes the server. */
const listening = (
  server: Server,
  port: number,
): Effect.Effect<number, ProxyError> =>
  Effect.callback((resume) => {
    server.on("error", () => {
      resume(
        Effect.fail(new ProxyError({ message: "The proxy cannot listen." })),
      );
    });
    server.listen(port, LOOPBACK, () => {
      const address = server.address();
      resume(
        address === null || typeof address === "string"
          ? Effect.fail(new ProxyError({ message: "The proxy has no port." }))
          : Effect.succeed(address.port),
      );
    });
    return Effect.sync(() => {
      server.close();
    });
  });

/**
 * The front proxy of the web app, on the loopback address. `/panel/` (with
 * WebSocket upgrades) goes to the Node with the `Host` unchanged, and
 * everything else to the colour that the state file names. A request that
 * runs already finishes on the upstream it started on.
 */
export const startProxy = (
  options: ProxyOptions,
): Effect.Effect<Proxy, ProxyError> =>
  Effect.gen(function* () {
    const server = makeServer({ held: { count: 0 }, options });
    const sockets = trackConnections(server);
    const port = yield* listening(server, options.port);
    const close: Proxy["close"] = Effect.callback((done) => {
      stopServer(server, sockets, () => {
        done(Effect.void);
      });
    });
    return { close, port };
  });
