import { createServer as createProxy } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { type AddressInfo, connect, type Server } from "node:net";
import type { Duplex } from "node:stream";

import { issue } from "./x509.js";

/**
 * A local TLS world for contract tests of outbound calls: a certificate
 * authority made for the test, a TLS server it signed, and a CONNECT proxy.
 * The proxy sends every tunnel to the TLS server, whatever host the caller
 * named, so a call to a public name stays on loopback, and a call that works
 * through the proxy alone shows the proxy carried it.
 */

export type TlsWorld = {
  /** The PEM of the authority that signed the TLS server. */
  readonly authority: string;
  readonly close: () => Promise<void>;
  /** The `host:port` of every tunnel the proxy opened. */
  readonly proxied: readonly string[];
  readonly proxyUrl: string;
  /** The `Host` header and path of every request the TLS server answered. */
  readonly requests: readonly string[];
  readonly serverPort: number;
};

const listen = async (server: Server) => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
};

const stop = (server: Server) =>
  new Promise<void>((done) =>
    server.close(() => {
      done();
    }),
  );

type Answers = (path: string) => unknown;

/** Remembers a socket until it closes, so the world can end it. */
const track = (open: Set<Duplex>, socket: Duplex) => {
  open.add(socket);
  socket.on("close", () => open.delete(socket));
};

/** A certificate authority, and a server certificate it signed for `hosts`. */
const issueCertificates = (hosts: readonly string[]) => {
  const authority = issue({ serial: 1, subject: "Test authority" });
  const server = issue({
    authority,
    hosts: ["localhost", "127.0.0.1", ...hosts],
    serial: 2,
    subject: "Test server",
  });
  return {
    authority: authority.certificate,
    certificate: server.certificate,
    key: server.key.export({ format: "pem", type: "pkcs8" }).toString(),
  };
};

const startTlsServer = async (
  certificate: { readonly certificate: string; readonly key: string },
  respond: Answers,
  seen: { readonly open: Set<Duplex>; readonly requests: string[] },
) => {
  const server = createTlsServer(
    { cert: certificate.certificate, key: certificate.key },
    (request, response) => {
      seen.requests.push(`${request.headers.host ?? ""}${request.url ?? ""}`);
      // No keep-alive: a pooled connection would skip the certificate check of the next call.
      response.writeHead(200, {
        ["connection"]: "close",
        ["content-type"]: "application/json",
      });
      response.end(JSON.stringify(respond(request.url ?? "")));
    },
  );
  server.on("connection", (socket) => {
    track(seen.open, socket);
  });
  return { port: await listen(server), server };
};

const startProxy = async (
  target: number,
  proxied: string[],
  open: Set<Duplex>,
) => {
  const server = createProxy();
  server.on("connect", (request, client) => {
    proxied.push(request.url ?? "");
    const upstream = connect(target, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(client);
      client.pipe(upstream);
    });
    track(open, client);
    track(open, upstream);
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  return { port: await listen(server), server };
};

/**
 * Starts the world. The TLS server answers each request with `respond(path)`
 * as JSON and is valid for `localhost`, `127.0.0.1` and every name in `hosts`.
 */
export const startTlsWorld = async (
  hosts: readonly string[],
  respond: Answers,
): Promise<TlsWorld> => {
  const certificates = issueCertificates(hosts);
  const requests: string[] = [];
  const proxied: string[] = [];
  const open = new Set<Duplex>();
  const tls = await startTlsServer(certificates, respond, { open, requests });
  const proxy = await startProxy(tls.port, proxied, open);
  return {
    authority: certificates.authority,
    close: async () => {
      open.forEach((socket) => socket.destroy());
      await Promise.all([stop(tls.server), stop(proxy.server)]);
    },
    proxied,
    proxyUrl: `http://127.0.0.1:${String(proxy.port)}`,
    requests,
    serverPort: tls.port,
  };
};
