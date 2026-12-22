import { createServer, request, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";

import { stopServer, trackConnections } from "../serve/forward/index.ts";

/** A loopback server that answers its own name and records each `Host` it got. */
export type Upstream = {
  readonly close: () => Promise<void>;
  readonly hosts: string[];
  readonly port: number;
  readonly server: Server;
};

type ListenOptions = {
  /** How long each plain request waits before it answers. */
  readonly delayMs?: number;
  /** A fixed port instead of a free one. */
  readonly port?: number;
};

const SWITCHING =
  "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n";

/** The echo server: plain requests answer `<name> <url>`, upgrades echo as `<name>:<chunk>`. */
const echoServer = (name: string, hosts: string[], delayMs: number): Server => {
  const server = createServer((incoming, response) => {
    hosts.push(incoming.headers.host ?? "");
    setTimeout(() => {
      response.setHeader("content-type", "text/plain; charset=utf-8");
      response.end(`${name} ${incoming.url ?? ""}`);
    }, delayMs);
  });
  server.on("upgrade", (incoming, socket) => {
    hosts.push(incoming.headers.host ?? "");
    socket.write(SWITCHING);
    socket.on("data", (chunk: Buffer) => {
      socket.write(`${name}:${chunk.toString("utf8")}`);
    });
  });
  return server;
};

/**
 * A loopback upstream. A plain request gets `<name> <url>`, and an upgrade
 * gets a 101 and then echoes each chunk as `<name>:<chunk>`.
 */
export const listen = (
  name: string,
  options: ListenOptions = {},
): Promise<Upstream> =>
  new Promise((resolve, reject) => {
    const hosts: string[] = [];
    const server = echoServer(name, hosts, options.delayMs ?? 0);
    const sockets = trackConnections(server);
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve({
        close: () =>
          new Promise<void>((done) => {
            stopServer(server, sockets, done);
          }),
        hosts,
        port: (server.address() as AddressInfo).port,
        server,
      });
    });
  });

/** A loopback port that nothing listens on right now. */
export const freePort = async (): Promise<number> => {
  const probe = await listen("probe");
  const { port } = probe;
  await probe.close();
  return port;
};

/** What a plain GET answered. */
export type Answer = {
  readonly body: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly status: number;
};

/** A GET over plain HTTP on the loopback address, with its own connection. */
export const get = (
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<Answer> =>
  new Promise((resolve, reject) => {
    request(
      { agent: false, headers, host: "127.0.0.1", path, port },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            body: Buffer.concat(chunks).toString("utf8"),
            headers: response.headers,
            status: response.statusCode ?? 0,
          });
        });
      },
    )
      .on("error", reject)
      .end();
  });

/**
 * An upgrade through `port`: writes the upgrade request by hand, then sends
 * `text` once the 101 arrives and gives the echo. A refusal gives the status
 * line instead.
 */
export const upgrade = (
  port: number,
  path: string,
  text: string,
): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: maia.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
      );
    });
    let opened = false;
    socket.on("data", (chunk: Buffer) => {
      const answer = chunk.toString("utf8");
      if (!opened && answer.startsWith("HTTP/1.1 101")) {
        opened = true;
        socket.write(text);
        return;
      }
      socket.destroy();
      resolve(opened ? answer : (answer.split("\r\n")[0] ?? ""));
    });
    socket.on("error", reject);
  });
