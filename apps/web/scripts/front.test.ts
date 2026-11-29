import type { X509Certificate } from "node:crypto";
import { request } from "node:https";
import { connect } from "node:tls";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Front, startFront } from "./front.ts";
import { listen, type Upstream } from "./testing/upstream.ts";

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

/** The certificate the front presents in its TLS handshake. */
const certificateOf = (front: Front) =>
  new Promise<undefined | X509Certificate>((resolve, reject) => {
    const { hostname, port } = new URL(front.origin);
    const socket = connect(
      { host: hostname, port: Number(port), rejectUnauthorized: false },
      () => {
        resolve(socket.getPeerX509Certificate());
        socket.destroy();
      },
    );
    socket.on("error", reject);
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
    await next.close();
    await node.close();
  });

  it("presents a P-256 certificate of the loopback address, which a browser accepts", async () => {
    const certificate = await certificateOf(front);
    expect(certificate?.publicKey.asymmetricKeyDetails?.namedCurve).toBe(
      "prime256v1",
    );
    expect(certificate?.subjectAltName).toBe("IP Address:127.0.0.1");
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
