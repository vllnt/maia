import { createServer, request, Server } from "node:http";
import {
  type AddressInfo,
  connect,
  createServer as createNetServer,
  type Server as NetServer,
} from "node:net";
import type { Duplex } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import { forward, LOOPBACK, tunnel } from "./forward.ts";

const portOf = (server: NetServer) => (server.address() as AddressInfo).port;

const listening = <T extends NetServer>(server: T) =>
  new Promise<T>((resolve) => {
    server.listen(0, LOOPBACK, () => {
      resolve(server);
    });
  });

const ignore = () => {
  // The browser's own error on its abort is the point of the test, not a failure.
};

/** Resolves "still open" when the upstream outlives the wait. */
const closedWithin = (closed: Promise<"closed">) =>
  Promise.race([
    closed,
    new Promise<"still open">((resolve) => {
      setTimeout(resolve, 2000, "still open");
    }),
  ]);

const servers: NetServer[] = [];

afterEach(() => {
  servers.splice(0).forEach((server) => {
    if (server instanceof Server) server.closeAllConnections();
    server.close();
  });
});

describe("forward", () => {
  it("drops the upstream request once the browser leaves before the answer", async () => {
    const closed = Promise.withResolvers<"closed">();
    const arrived = Promise.withResolvers<true>();
    // An upstream that never answers, as a slow Node read does.
    const upstream = await listening(
      createServer((incoming) => {
        incoming.socket.once("close", () => {
          closed.resolve("closed");
        });
        arrived.resolve(true);
      }),
    );
    const front = await listening(
      createServer((incoming, response) => {
        forward(incoming, response, portOf(upstream));
      }),
    );
    servers.push(upstream, front);
    const browser = request({
      headers: { connection: "keep-alive" },
      host: LOOPBACK,
      path: "/panel/api/operations",
      port: portOf(front),
    });
    browser.on("error", ignore);
    browser.end();
    await arrived.promise;
    browser.destroy();
    expect(await closedWithin(closed.promise)).toBe("closed");
  });
});

describe("tunnel", () => {
  it("closes the upstream once the browser's side closes before its end", async () => {
    const closed = Promise.withResolvers<"closed">();
    const arrived = Promise.withResolvers<true>();
    // An upstream that takes the upgrade and stays open, as an observation stream does.
    const upstream = await listening(
      createNetServer((socket) => {
        socket.on("error", ignore);
        socket.once("close", () => {
          closed.resolve("closed");
        });
        socket.once("data", () => {
          arrived.resolve(true);
        });
      }),
    );
    const browserSide = Promise.withResolvers<Duplex>();
    const front = createServer();
    front.on("upgrade", (incoming, socket, head) => {
      tunnel({ head, request: incoming, socket }, portOf(upstream));
      browserSide.resolve(socket);
    });
    servers.push(upstream, await listening(front));
    const browser = connect(portOf(front), LOOPBACK);
    browser.on("error", ignore);
    browser.write(
      "GET /panel/api/observations HTTP/1.1\r\nHost: front\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    );
    await arrived.promise;
    // The front drops the browser's side, as a stop or a time-out does: no end reaches the pipe.
    const side = await browserSide.promise;
    side.destroy();
    expect(await closedWithin(closed.promise)).toBe("closed");
    browser.destroy();
  });
});
