import type { X509Certificate } from "node:crypto";
import { request } from "node:https";
import { connect } from "node:tls";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { listen, type Upstream } from "../testing/upstream.ts";

import { type Front, startFront } from "./front.ts";

const SOCKET_TIMEOUT_MS = 5000;

/** Runs a socket request under a hard total deadline so trickling traffic cannot extend it. */
const withDeadline = <TValue>(
  label: string,
  run: (
    onCancel: (cancel: (error: Error) => void) => void,
    resolve: (value: TValue) => void,
    reject: (error: Error) => void,
  ) => void,
): Promise<TValue> =>
  new Promise<TValue>((resolve, reject) => {
    const state: { cancel?: (error: Error) => void } = {};
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      settle();
    };
    const timer = setTimeout(() => {
      const error = new Error(`Timed out ${label}`);
      state.cancel?.(error);
      reject(error);
    }, SOCKET_TIMEOUT_MS);
    run(
      (cancel) => {
        state.cancel = cancel;
      },
      (value) => {
        finish(() => {
          resolve(value);
        });
      },
      (error) => {
        finish(() => {
          reject(error);
        });
      },
    );
  });

/** The body of a GET through the front. */
const get = (front: Front, path: string) =>
  withDeadline<string>(`requesting ${path}`, (onCancel, resolve, reject) => {
    const outgoing = request(
      `${front.origin}${path}`,
      { ca: front.certificate },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve(Buffer.concat(chunks).toString("utf8"));
        });
      },
    );
    onCancel((error) => outgoing.destroy(error));
    outgoing.on("error", reject).end();
  });

const OPERATIONS = "/panel/api/operations";

const operation = (method: string) =>
  JSON.stringify({
    kind: "request",
    messageId: "message_1",
    payload: { method, parameters: {} },
    protocolVersion: "1",
  });

const WRITE = operation("turn.send");
const READ = operation("project.list");

/** A page load (`page`) or an operation POST (`body`) through the front: its status, body and cookie. */
const call = (
  front: Front,
  path: string,
  options: {
    readonly body?: string;
    readonly cookie?: string;
    readonly page?: boolean;
  },
) =>
  withDeadline<{ body: string; cookie?: string; status: number }>(
    `calling ${path}`,
    (onCancel, resolve, reject) => {
      const outgoing = request(
        `${front.origin}${path}`,
        {
          ca: front.certificate,
          headers: {
            ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
            ...(options.page === true
              ? { ["sec-fetch-dest"]: "document" }
              : {}),
          },
          method: options.body === undefined ? "GET" : "POST",
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            const cookie = response.headers["set-cookie"]?.[0];
            resolve({
              body: Buffer.concat(chunks).toString("utf8"),
              ...(cookie === undefined ? {} : { cookie }),
              status: response.statusCode ?? 0,
            });
          });
        },
      );
      onCancel((error) => outgoing.destroy(error));
      outgoing.on("error", reject).end(options.body);
    },
  );

/** An upgrade through the front, with `cookie` when given: sends "ping" once the tunnel opens and returns the echo. */
const upgrade = (front: Front, path: string, cookie?: string) =>
  withDeadline<string>(`upgrading ${path}`, (onCancel, resolve, reject) => {
    const outgoing = request(`${front.origin}${path}`, {
      ca: front.certificate,
      headers: {
        connection: "Upgrade",
        ...(cookie === undefined ? {} : { cookie }),
        upgrade: "websocket",
      },
    });
    onCancel((error) => outgoing.destroy(error));
    outgoing
      .on("response", (response) => {
        response.resume();
        outgoing.destroy();
        reject(
          new Error(
            `Expected upgrade on ${path}, received HTTP ${String(response.statusCode ?? 0)}`,
          ),
        );
      })
      .on("upgrade", (_response, socket) => {
        onCancel((error) => socket.destroy(error));
        socket.once("error", reject);
        socket.once("close", () => {
          reject(new Error(`Upgrade socket closed before echo on ${path}`));
        });
        socket.once("data", (chunk: Buffer) => {
          resolve(chunk.toString("utf8"));
          socket.destroy();
        });
        socket.write("ping");
      })
      .on("error", reject)
      .end();
  });

/** The certificate the front presents in its TLS handshake. */
const certificateOf = (front: Front) =>
  withDeadline<undefined | X509Certificate>(
    "reading TLS certificate",
    (onCancel, resolve, reject) => {
      const { hostname, port } = new URL(front.origin);
      const socket = connect(
        { ca: front.certificate, host: hostname, port: Number(port) },
        () => {
          resolve(socket.getPeerX509Certificate());
          socket.destroy();
        },
      );
      onCancel((error) => socket.destroy(error));
      socket.on("error", reject);
    },
  );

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
    expect(await upgrade(front, "/panel/observe")).toBe("node:ping");
    expect(await upgrade(front, "/_next/hmr")).toBe("next:ping");
  });

  it("drops the Node's socket under the offline fixture and keeps Next's", async () => {
    const offline = await startFront({
      fixtures: true,
      nextPort: next.port,
      nodePort: node.port,
      port: 0,
    });
    const cookie = "maia-fixture=offline";
    await expect(upgrade(offline, "/panel/observe", cookie)).rejects.toThrow();
    expect(await upgrade(offline, "/_next/hmr", cookie)).toBe("next:ping");
    await offline.close();
  });

  it("lays no fixture unless its caller turns fixtures on", async () => {
    const load = await call(front, "/sessions?mock=refused", { page: true });
    expect(load.cookie).toBeUndefined();
    const write = await call(front, OPERATIONS, {
      body: WRITE,
      cookie: "maia-fixture=refused",
    });
    expect(write.body).toBe(`node ${OPERATIONS}`);
  });

  it("keeps a page's ?mock= fixture for its Node requests, and forwards the rest", async () => {
    const mocked = await startFront({
      fixtures: true,
      nextPort: next.port,
      nodePort: node.port,
      port: 0,
    });
    const load = await call(mocked, "/sessions?mock=reader", { page: true });
    expect(load.body).toBe("next /sessions?mock=reader");
    expect(load.cookie).toMatch(/^maia-fixture=reader;/u);
    const cookie = "maia-fixture=reader";
    const refused = await call(mocked, OPERATIONS, { body: WRITE, cookie });
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.body)).toMatchObject({
      payload: { error: { code: "role_denied" }, ok: false },
    });
    const read = await call(mocked, OPERATIONS, { body: READ, cookie });
    expect(read.body).toBe(`node ${OPERATIONS}`);
    const plain = await call(mocked, "/sessions", { page: true });
    expect(plain.cookie).toMatch(/^maia-fixture=; .*Max-Age=0/u);
    await mocked.close();
  });

  it("answers 502 when the upstream is down", async () => {
    const lonely = await startFront({ nextPort: 1, nodePort: 1, port: 0 });
    const request502 = await new Promise<number>((resolve, reject) => {
      request(`${lonely.origin}/`, { ca: lonely.certificate }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      })
        .on("error", reject)
        .end();
    });
    await lonely.close();
    expect(request502).toBe(502);
  });

  it("holds its bound port on 503 until setNodePort wires the Node upstream", async () => {
    const bound = await startFront({ nextPort: next.port, port: 0 });
    try {
      const certificate = await certificateOf(bound);
      expect(certificate?.subjectAltName).toBe("IP Address:127.0.0.1");
      const pendingPanel = await call(bound, "/panel/api/operations", {});
      const pendingPage = await call(bound, "/sessions", {});
      expect(pendingPanel.status).toBe(503);
      expect(pendingPage.status).toBe(503);
      await expect(upgrade(bound, "/panel/observe")).rejects.toMatchObject({
        code: "ECONNRESET",
      });
      expect(() => {
        bound.setNodePort(0);
      }).toThrow(RangeError);

      const origin = bound.origin;
      bound.setNodePort(node.port);
      expect(bound.origin).toBe(origin);
      expect(await get(bound, "/panel/api/operations")).toBe(
        "node /panel/api/operations",
      );
      expect(await get(bound, "/sessions")).toBe("next /sessions");
      expect(await upgrade(bound, "/panel/observe")).toBe("node:ping");
      expect(await upgrade(bound, "/_next/hmr")).toBe("next:ping");
    } finally {
      await bound.close();
    }
  });
});
