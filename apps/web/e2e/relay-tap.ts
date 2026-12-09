/**
 * TEST INFRASTRUCTURE. Transparent loopback proxy in front of a test Node that
 * records authenticated paired `/api/v1/observations` WebSocket upgrades and
 * delivered `observe.events` / `session.attach` frames, so seeded mobile runs
 * prove native stream relay delivery directly rather than fallback polling.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { connect as tcpConnect } from "node:net";
import type { Duplex } from "node:stream";

const OBSERVE_FRAME =
  /"kind":"(?:snapshot|event)","operationId":"observe\.events"/u;
const ATTACH_FRAME =
  /"kind":"(?:attached|records|synchronized)","terminal":false,"operationId":"session\.attach"/u;

export type RelayTapStats = {
  attach: number;
  observe: number;
  upgrades: number;
};

export type RelayTap = {
  readonly close: () => Promise<void>;
  readonly origin: string;
  readonly stats: RelayTapStats;
};

/** Rewrites the Host header to the upstream Node origin on raw upgrade headers. */
const forwardedHeaders = (rawHeaders: readonly string[], host: string) =>
  rawHeaders
    .flatMap((value, index, all) =>
      index % 2 === 0
        ? [
            `${value}: ${value.toLowerCase() === "host" ? host : (all[index + 1] ?? "")}`,
          ]
        : [],
    )
    .join("\r\n");

/** Scans unmasked server-to-client WebSocket chunks for 101 upgrades and stream frames. */
const createFrameScanner = (paired: boolean, stats: RelayTapStats) => {
  let tail = "";
  let upgraded = false;
  return (chunk: Buffer) => {
    if (!paired) return;
    const text = tail + chunk.toString("latin1");
    if (!upgraded && text.startsWith("HTTP/1.1 101")) {
      upgraded = true;
      stats.upgrades += 1;
    }
    if (upgraded && OBSERVE_FRAME.test(text)) stats.observe += 1;
    if (upgraded && ATTACH_FRAME.test(text)) stats.attach += 1;
    tail = text.slice(-96);
  };
};

const forwardHttp = (
  target: URL,
  incoming: IncomingMessage,
  response: ServerResponse,
) => {
  const upstream = httpRequest(
    {
      headers: { ...incoming.headers, host: target.host },
      host: target.hostname,
      method: incoming.method,
      path: incoming.url,
      port: target.port,
    },
    (reply) => {
      response.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  incoming.pipe(upstream);
};

type UpgradeContext = {
  readonly head: Buffer;
  readonly incoming: IncomingMessage;
  readonly socket: Duplex;
};

const forwardUpgrade = (
  target: URL,
  stats: RelayTapStats,
  { head, incoming, socket }: UpgradeContext,
) => {
  const paired =
    incoming.url === "/api/v1/observations" &&
    /^Maia-Pairing\s+\S+/u.test(incoming.headers.authorization ?? "");
  const upstream = tcpConnect(Number(target.port), target.hostname);
  const headers = forwardedHeaders(incoming.rawHeaders, target.host);
  upstream.write(
    `${incoming.method ?? "GET"} ${incoming.url ?? "/"} HTTP/1.1\r\n${headers}\r\n\r\n`,
  );
  if (head.length > 0) upstream.write(head);
  upstream.on("data", createFrameScanner(paired, stats));
  upstream.pipe(socket).on("error", () => {
    upstream.destroy();
  });
  socket.pipe(upstream).on("error", () => {
    socket.destroy();
  });
};

/** Starts a loopback relay tap forwarding HTTP and WebSocket upgrades to `origin`. */
export const startRelayTap = async (origin: string): Promise<RelayTap> => {
  const target = new URL(origin);
  const stats: RelayTapStats = { attach: 0, observe: 0, upgrades: 0 };
  const server = createServer((incoming, response) => {
    forwardHttp(target, incoming, response);
  });
  server.on("upgrade", (incoming, socket, head) => {
    forwardUpgrade(target, stats, { head, incoming, socket });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
    origin: `http://127.0.0.1:${String(port)}`,
    stats,
  };
};
