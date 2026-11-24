import { createServer, type Server } from "node:http";
import { request } from "node:https";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Front, startFront } from "./front.ts";

type Upstream = {
  readonly hosts: string[];
  readonly port: number;
  readonly server: Server;
};

/** A loopback server that answers its own name and records each `Host` it got. */
const listen = (name: string): Promise<Upstream> =>
  new Promise((resolve) => {
    const hosts: string[] = [];
    const server = createServer((incoming, response) => {
      hosts.push(incoming.headers.host ?? "");
      response.end(`${name} ${incoming.url ?? ""}`);
    });
    server.on("upgrade", (incoming, socket) => {
      hosts.push(incoming.headers.host ?? "");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
      socket.on("data", (chunk: Buffer) => {
        socket.write(`${name}:${chunk.toString("utf8")}`);
      });
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ hosts, port: (server.address() as AddressInfo).port, server });
    });
  });

/** The body of a GET through the front. */
const get = (front: Front, path: string) =>
  new Promise<string>((resolve, reject) => {
    request(
      `${front.origin}${path}`,
      { rejectUnauthorized: false },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve(Buffer.concat(chunks).toString("utf8"));
        });
      },
    )
      .on("error", reject)
      .end();
  });

/** An upgrade through the front: sends `text` once the tunnel opens and returns the echo. */
const upgrade = (front: Front, path: string, text: string) =>
  new Promise<string>((resolve, reject) => {
    request(`${front.origin}${path}`, {
      headers: { connection: "Upgrade", upgrade: "websocket" },
      rejectUnauthorized: false,
    })
      .on("upgrade", (_response, socket) => {
        socket.once("data", (chunk: Buffer) => {
          socket.destroy();
          resolve(chunk.toString("utf8"));
        });
        socket.write(text);
      })
      .on("error", reject)
      .end();
  });

describe("the development front", () => {
  let next: Upstream;
  let node: Upstream;
  let front: Front;

  beforeAll(async () => {
    next = await listen("next");
    node = await listen("node");
    front = await startFront({
      nextPort: next.port,
      nodePort: node.port,
      port: 0,
    });
  });

  afterAll(async () => {
    await front.close();
    next.server.close();
    node.server.close();
  });

  it("sends /panel/ to the Node and every other path to Next", async () => {
    const answers = await Promise.all(
      [
        "/panel/api/operations",
        "/panel",
        "/sessions?project=one",
        "/panelist",
      ].map((path) => get(front, path)),
    );
    expect(answers).toStrictEqual([
      "node /panel/api/operations",
      "node /panel",
      "next /sessions?project=one",
      "next /panelist",
    ]);
  });

  it("leaves the Host as the browser sent it, for the Node and for Next alike", async () => {
    next.hosts.length = 0;
    node.hosts.length = 0;
    await get(front, "/panel/");
    await get(front, "/");
    const host = new URL(front.origin).host;
    expect(node.hosts).toStrictEqual([host]);
    expect(next.hosts).toStrictEqual([host]);
  });

  it("tunnels an upgrade to the upstream that owns the path", async () => {
    expect(await upgrade(front, "/panel/observe", "ping")).toBe("node:ping");
    expect(await upgrade(front, "/_next/hmr", "ping")).toBe("next:ping");
  });

  it("answers 502 when the upstream is down", async () => {
    const lonely = await startFront({ nextPort: 1, nodePort: 1, port: 0 });
    const request502 = await new Promise<number>((resolve, reject) => {
      request(
        `${lonely.origin}/`,
        { rejectUnauthorized: false },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      )
        .on("error", reject)
        .end();
    });
    await lonely.close();
    expect(request502).toBe(502);
  });
});
