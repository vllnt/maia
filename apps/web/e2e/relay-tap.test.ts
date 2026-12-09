import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it } from "vitest";

import { startRelayTap } from "./relay-tap.ts";

/** Builds an unmasked RFC 6455 server-to-client text frame. */
const textFrame = (payload: string) => {
  const body = Buffer.from(payload, "utf8");
  const header =
    body.length < 126
      ? Buffer.from([0x81, body.length])
      : Buffer.from([129, 126, (body.length >> 8) & 255, body.length & 255]);
  return Buffer.concat([header, body]);
};

describe("the loopback relay tap", () => {
  it("records paired /api/v1/observations upgrades and observe/attach frames while ignoring plain HTTP", async () => {
    const upstream = createServer((incoming, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(incoming.headers.host ?? "");
    });
    upstream.on("upgrade", (incoming, socket) => {
      const paired = incoming.headers.authorization === "Maia-Pairing secret";
      if (!paired) {
        socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
        return;
      }
      socket.write("HTTP/1.1 101 Switching Protocols\r\n\r\n");
      socket.write(
        textFrame(
          '{"kind":"snapshot","operationId":"observe.events","sequence":"0"}',
        ),
      );
      socket.write(
        textFrame(
          '{"kind":"records","terminal":false,"operationId":"session.attach"}',
        ),
      );
      socket.end();
    });
    await new Promise<void>((resolve) => {
      upstream.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    const { port } = upstream.address() as AddressInfo;
    const tap = await startRelayTap(`http://127.0.0.1:${String(port)}`);
    try {
      const httpReply = await fetch(`${tap.origin}/api/v1/operations`);
      expect(await httpReply.text()).toBe(`127.0.0.1:${String(port)}`);
      expect(tap.stats).toEqual({ attach: 0, observe: 0, upgrades: 0 });
      await new Promise<void>((resolve) => {
        const client = new WebSocket(
          `${tap.origin.replace("http:", "ws:")}/api/v1/observations`,
        );
        client.addEventListener("error", () => {
          resolve();
        });
        client.addEventListener("close", () => {
          resolve();
        });
      });
      expect(tap.stats).toEqual({ attach: 0, observe: 0, upgrades: 0 });
      const rawUpgrade = await new Promise<string>((resolve, reject) => {
        void import("node:net").then(({ connect }) => {
          const tapPort = Number(new URL(tap.origin).port);
          const socket = connect(tapPort, "127.0.0.1", () => {
            socket.write(
              `GET /api/v1/observations HTTP/1.1\r\nHost: 127.0.0.1:${String(tapPort)}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nAuthorization: Maia-Pairing secret\r\n\r\n`,
            );
          });
          let received = "";
          socket.on("data", (chunk) => {
            received += chunk.toString("latin1");
          });
          socket.on("end", () => {
            resolve(received);
          });
          socket.on("error", reject);
        });
      });
      expect(rawUpgrade).toContain("HTTP/1.1 101");
      expect(tap.stats).toEqual({ attach: 1, observe: 1, upgrades: 1 });
    } finally {
      await tap.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => {
        upstream.close(() => {
          resolve();
        });
      });
    }
  });
});
