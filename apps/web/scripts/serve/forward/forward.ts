import {
  type IncomingMessage,
  request as httpRequest,
  type ServerResponse,
} from "node:http";
import { connect, type Server } from "node:net";
import type { Duplex } from "node:stream";

/** Every upstream of the web app listens on the IPv4 loopback address. */
export const LOOPBACK = "127.0.0.1";

/** Whether a request line's target belongs to the Node: `/panel` and everything under `/panel/`. */
export const isPanelPath = (url: string | undefined): boolean => {
  const [path = "/"] = (url ?? "/").split("?");
  return path === "/panel" || path.startsWith("/panel/");
};

/**
 * One request to the upstream. The headers pass as they came, so the `Host`
 * the browser sent reaches the upstream unchanged, which the Node's panel
 * guard needs. The proxy adds no `X-Forwarded-*` header. Each request opens its own
 * connection: a pooled one to a server that has since stopped (a colour after
 * a swap, a Node after a restart) would fail the next request that reused it.
 * A browser that leaves before the answer drops the upstream request with it.
 * The caller writes the body: `forward` streams it, and a caller that read
 * it already ends the upstream request with it.
 */
export const upstreamOf = (
  request: IncomingMessage,
  response: ServerResponse,
  port: number,
) => {
  const upstream = httpRequest(
    {
      agent: false,
      headers: request.headers,
      host: LOOPBACK,
      method: request.method,
      path: request.url,
      port,
    },
    (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (response.headersSent) response.destroy();
    else response.writeHead(502).end();
  });
  // A browser that leaves before the answer frees the upstream's slot at once.
  response.once("close", () => {
    if (!response.writableFinished) upstream.destroy();
  });
  return upstream;
};

/** One request to the upstream, its body streamed as it arrives (`upstreamOf`). */
export const forward = (
  request: IncomingMessage,
  response: ServerResponse,
  port: number,
) => {
  request.pipe(upstreamOf(request, response, port));
};

/** The request line and headers of an upgrade, byte for byte as the browser sent them. */
const requestHead = (request: IncomingMessage): string => {
  const headers = Array.from(
    { length: request.rawHeaders.length / 2 },
    (_, index) =>
      `${request.rawHeaders[2 * index] ?? ""}: ${request.rawHeaders[2 * index + 1] ?? ""}`,
  );
  return [
    `${request.method ?? "GET"} ${request.url ?? "/"} HTTP/${request.httpVersion}`,
    ...headers,
    "",
    "",
  ].join("\r\n");
};

/** An upgrade the browser asked for: its request, its socket and the bytes read past the headers. */
export type Upgrade = {
  readonly head: Buffer;
  readonly request: IncomingMessage;
  readonly socket: Duplex;
};

/**
 * An upgrade (a WebSocket) as a plain byte tunnel to the upstream. When the
 * browser's side closes, the upstream goes too, so the upstream's
 * connection slot frees. A browser's own end already reaches the upstream
 * through the pipe; a browser side destroyed before its end (a stop, a
 * time-out) reaches it by this close alone. `onAnswer` sees the upstream's
 * first bytes, its answer to the upgrade.
 */
export const tunnel = (
  { head, request, socket }: Upgrade,
  port: number,
  onAnswer?: (answer: Buffer) => void,
) => {
  const upstream = connect(port, LOOPBACK, () => {
    upstream.write(requestHead(request));
    upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  if (onAnswer !== undefined) upstream.once("data", onAnswer);
  const end = () => {
    socket.destroy();
    upstream.destroy();
  };
  upstream.on("error", end);
  socket.on("error", end);
  // The upstream's own end reaches the browser through the pipe, flushed.
  socket.once("close", () => {
    upstream.destroy();
  });
};

/** The open connections of a server, tunnels included: they outlive `close`, so a stop drops them itself. */
export const trackConnections = (server: Server): ReadonlySet<Duplex> => {
  const sockets = new Set<Duplex>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
    });
  });
  return sockets;
};

/** Stops the server, drops every tracked connection and calls `done` after the server closes. */
export const stopServer = (
  server: Server,
  sockets: ReadonlySet<Duplex>,
  done: () => void,
) => {
  server.close(done);
  sockets.forEach((socket) => {
    socket.destroy();
  });
};
