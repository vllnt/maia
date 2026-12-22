import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request as httpRequest,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import { Effect, FiberSet, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  type BrowserNetwork,
  type BrowserProxy,
  type Gate,
  grantOf,
  makeGate,
  PROXY_USERNAME,
  proxyOf,
  recordRefusal,
  resolveHost,
  splitAuthority,
  systemBrowserNetwork,
} from "./gate.js";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "upgrade",
]);

const endToEnd = (headers: IncomingHttpHeaders): IncomingHttpHeaders =>
  Object.fromEntries(
    Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name)),
  );

const CHALLENGE = `Proxy-Authenticate: Basic realm="${PROXY_USERNAME}"`;

/** The gate and the scoped runner its socket callbacks start Effects with. */
type Link = {
  readonly gate: Gate;
  readonly run: (effect: Effect.Effect<void>) => unknown;
};

type Exchange = {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
};

/** An `http:` URL's port, 80 when it names none. */
/** The port an http URL names, 80 when it names none. */
export const portOf = (url: URL): number =>
  url.port === "" ? 80 : Number(url.port);

/** Sends the request upstream to the checked address and streams the answer back. */
const relay = ({ request, response }: Exchange, address: string, url: URL) => {
  const upstream = httpRequest({
    headers: endToEnd(request.headers),
    host: address,
    method: request.method,
    path: `${url.pathname}${url.search}`,
    port: portOf(url),
    setHost: false,
  });
  upstream.on("response", (answer) => {
    response.writeHead(answer.statusCode ?? 502, endToEnd(answer.headers));
    answer.pipe(response);
  });
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.pipe(upstream);
};

const forwardRequest = (link: Link, exchange: Exchange): void => {
  const { request, response } = exchange;
  const grant = grantOf(link.gate, request.headers["proxy-authorization"]);
  if (grant === undefined) {
    response.writeHead(407, {
      "proxy-authenticate": `Basic realm="${PROXY_USERNAME}"`,
    });
    response.end();
    return;
  }
  const url = URL.canParse(request.url ?? "")
    ? new URL(request.url ?? "")
    : undefined;
  if (url?.protocol !== "http:") {
    recordRefusal(grant, url?.hostname ?? "", "scheme");
    response.writeHead(403).end();
    return;
  }
  const target = { host: url.hostname, port: portOf(url) };
  link.run(
    Effect.map(resolveHost(link.gate, target, grant), (found) => {
      if (found.admitted) {
        relay(exchange, found.address, url);
        return;
      }
      recordRefusal(grant, url.hostname, found.reason);
      response.writeHead(403).end();
    }),
  );
};

type Connection = {
  readonly head: Buffer;
  readonly request: IncomingMessage;
  readonly socket: Duplex;
};

/** Joins the client's socket to the checked address once it connects. */
const splice = (
  { head, socket }: Connection,
  port: number,
  address: string,
) => {
  const upstream = connect(port, address);
  upstream.on("error", () => socket.destroy());
  socket.on("close", () => upstream.destroy());
  upstream.once("connect", () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
};

const tunnel = (link: Link, connection: Connection): void => {
  const { request, socket } = connection;
  socket.on("error", () => socket.destroy());
  const grant = grantOf(link.gate, request.headers["proxy-authorization"]);
  if (grant === undefined) {
    socket.end(
      `HTTP/1.1 407 Proxy Authentication Required\r\n${CHALLENGE}\r\n\r\n`,
    );
    return;
  }
  const target = splitAuthority(request.url ?? "");
  if (target === undefined) {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return;
  }
  link.run(
    Effect.map(resolveHost(link.gate, target, grant), (found) => {
      if (found.admitted) {
        splice(connection, target.port, found.address);
        return;
      }
      recordRefusal(grant, target.host, found.reason);
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    }),
  );
};

const proxyUnavailable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "browser_unavailable",
    "The Node could not open its browser network gate.",
  );

/** A server that forwards and tunnels through the gate and tracks its sockets. */
const gateServer = (link: Link, sockets: Set<Socket>): Server => {
  const server = createServer((request, response) => {
    forwardRequest(link, { request, response });
  });
  server.on("connect", (request: IncomingMessage, socket: Duplex, head) => {
    tunnel(link, { head, request, socket });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return server;
};

const listen = (server: Server): Effect.Effect<number, NodeRuntimeError> =>
  Effect.callback<number, NodeRuntimeError>((resume) => {
    server.once("error", () => {
      resume(Effect.fail(proxyUnavailable()));
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resume(
        typeof address === "object" && address !== null
          ? Effect.succeed(address.port)
          : Effect.fail(proxyUnavailable()),
      );
    });
  });

/** Ends every connection, then waits for the server to close. */
const shut = (server: Server, sockets: ReadonlySet<Socket>) =>
  Effect.asVoid(
    Effect.callback<boolean>((resume) => {
      sockets.forEach((socket) => socket.destroy());
      server.close(() => {
        resume(Effect.succeed(true));
      });
    }),
  );

/**
 * Opens the gate on an ephemeral loopback port for the life of the scope.
 * Closing the scope closes the server and every connection through it.
 */
export const openBrowserProxy = (
  network: BrowserNetwork = systemBrowserNetwork,
): Effect.Effect<
  BrowserProxy & { readonly server: string },
  NodeRuntimeError,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const gate = makeGate(network);
    const run = yield* FiberSet.makeRuntime<never, unknown, never>();
    const sockets = new Set<Socket>();
    const server = gateServer({ gate, run }, sockets);
    const port = yield* Effect.acquireRelease(listen(server), () =>
      shut(server, sockets),
    );
    const serverUrl = `http://127.0.0.1:${String(port)}`;
    return { ...proxyOf(gate, serverUrl), server: serverUrl };
  });
