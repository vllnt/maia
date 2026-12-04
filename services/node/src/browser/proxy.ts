import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request as httpRequest,
  type ServerResponse,
} from "node:http";
import { connect, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import type { BrowserNetworkScope } from "@maiaos/protocol";
import { Effect, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import { admitsAddresses } from "./address.js";

/** Why the gate refused a connection: an address the scope excludes, a name that resolves to none, or a scheme other than http. */
export type BrowserRefusal = "private_address" | "scheme" | "unresolved";

/**
 * How the gate reaches the network: the addresses a host name resolves to,
 * which the policy checks, and the address it then dials. A test maps a
 * name to a public address and dials loopback; production dials what it
 * checked, so a second resolution can never swap the address (no DNS
 * rebinding).
 */
export type BrowserNetwork = {
  readonly dial: (address: string) => string;
  readonly lookup: (host: string) => Promise<readonly string[]>;
};

export const systemBrowserNetwork: BrowserNetwork = {
  dial: (address) => address,
  lookup: async (host) =>
    (await dnsLookup(host, { all: true, verbatim: true })).map(
      ({ address }) => address,
    ),
};

/** One context's proxy credential and what it last refused. */
type Grant = {
  blocked?: { readonly host: string; readonly reason: BrowserRefusal };
  readonly network: BrowserNetworkScope;
};

export type BrowserProxyCredential = {
  readonly password: string;
  readonly server: string;
  readonly username: string;
};

/**
 * The Node's network gate for its browser: an authenticated forward proxy
 * on loopback that every context must use. It resolves each host itself,
 * admits it only when every address fits the context's network scope and
 * dials the address it checked. Redirects, subresources, WebSockets and
 * TLS tunnels all pass through it, so none reach a refused address.
 */
export type BrowserProxy = {
  /** Admits `host` for `network`, or names why not. */
  readonly admit: (
    host: string,
    network: BrowserNetworkScope,
  ) => Effect.Effect<string, BrowserRefusal>;
  /** What the context with this credential last had refused, if anything since it was cleared. */
  readonly blocked: (password: string) => Grant["blocked"];
  readonly clearBlocked: (password: string) => void;
  readonly grant: (network: BrowserNetworkScope) => BrowserProxyCredential;
  readonly revoke: (password: string) => void;
};

const USERNAME = "maia";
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

/** `[::1]` → `::1`; a name stays as it is. */
const bareHost = (host: string): string =>
  host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

/** `example.com:443` or `[::1]:443`, split at the last colon outside brackets. */
const splitAuthority = (
  authority: string,
): { readonly host: string; readonly port: number } | undefined => {
  const match = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/u.exec(authority);
  const port = Number(match?.[2]);
  return match?.[1] === undefined || port < 1 || port > 65_535
    ? undefined
    : { host: bareHost(match[1]), port };
};

const passwordOf = (header: string | undefined): string | undefined => {
  const encoded = /^Basic ([A-Za-z0-9+/=]+)$/u.exec(header ?? "")?.[1];
  if (encoded === undefined) return undefined;
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  return decoded.startsWith(`${USERNAME}:`)
    ? decoded.slice(USERNAME.length + 1)
    : undefined;
};

const CHALLENGE = `Proxy-Authenticate: Basic realm="${USERNAME}"`;

type Admission =
  | { readonly address: string; readonly admitted: true }
  | { readonly admitted: false; readonly reason: BrowserRefusal };

const makeGate = (network: BrowserNetwork) => {
  const grants = new Map<string, Grant>();
  const resolve = async (
    host: string,
    scope: BrowserNetworkScope,
  ): Promise<Admission> => {
    const name = bareHost(host);
    const addresses =
      isIP(name) === 0
        ? await network.lookup(name).catch((): readonly string[] => [])
        : [name];
    const [first] = addresses;
    if (first === undefined) return { admitted: false, reason: "unresolved" };
    return admitsAddresses(scope, addresses)
      ? { address: network.dial(first), admitted: true }
      : { admitted: false, reason: "private_address" };
  };
  const refused = (grant: Grant, host: string, reason: BrowserRefusal) => {
    grant.blocked = { host: bareHost(host), reason };
  };
  return { grants, refused, resolve };
};

type Gate = ReturnType<typeof makeGate>;

const forwardRequest = (
  gate: Gate,
  request: IncomingMessage,
  response: ServerResponse,
): void => {
  const grant = gate.grants.get(
    passwordOf(request.headers["proxy-authorization"]) ?? "",
  );
  if (grant === undefined) {
    response.writeHead(407, {
      "proxy-authenticate": `Basic realm="${USERNAME}"`,
    });
    response.end();
    return;
  }
  const url = URL.canParse(request.url ?? "")
    ? new URL(request.url ?? "")
    : undefined;
  if (url?.protocol !== "http:") {
    gate.refused(grant, url?.hostname ?? "", "scheme");
    response.writeHead(403).end();
    return;
  }
  void gate.resolve(url.hostname, grant.network).then((admission) => {
    if (!admission.admitted) {
      gate.refused(grant, url.hostname, admission.reason);
      response.writeHead(403).end();
      return;
    }
    const { address } = admission;
    const upstream = httpRequest({
      headers: endToEnd(request.headers),
      host: address,
      method: request.method,
      path: `${url.pathname}${url.search}`,
      port: url.port === "" ? 80 : Number(url.port),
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
  });
};

const tunnel = (
  gate: Gate,
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): void => {
  socket.on("error", () => socket.destroy());
  const grant = gate.grants.get(
    passwordOf(request.headers["proxy-authorization"]) ?? "",
  );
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
  void gate.resolve(target.host, grant.network).then((admission) => {
    if (!admission.admitted) {
      gate.refused(grant, target.host, admission.reason);
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(target.port, admission.address);
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.once("connect", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
  });
};

const proxyUnavailable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "browser_unavailable",
    "The Node could not open its browser network gate.",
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
    const sockets = new Set<Socket>();
    const server = createServer((request, response) => {
      forwardRequest(gate, request, response);
    });
    server.on("connect", (request, socket, head) => {
      tunnel(gate, request, socket, head);
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    const port = yield* Effect.acquireRelease(
      Effect.callback<number, NodeRuntimeError>((resume) => {
        server.once("error", () => resume(Effect.fail(proxyUnavailable())));
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          resume(
            typeof address === "object" && address !== null
              ? Effect.succeed(address.port)
              : Effect.fail(proxyUnavailable()),
          );
        });
      }),
      () =>
        Effect.callback<void>((resume) => {
          sockets.forEach((socket) => socket.destroy());
          server.close(() => resume(Effect.void));
        }),
    );
    const serverUrl = `http://127.0.0.1:${String(port)}`;
    return {
      admit: (host, scope) =>
        Effect.promise(() => gate.resolve(host, scope)).pipe(
          Effect.flatMap((admission) =>
            admission.admitted
              ? Effect.succeed(admission.address)
              : Effect.fail(admission.reason),
          ),
        ),
      blocked: (password) => gate.grants.get(password)?.blocked,
      clearBlocked: (password) => {
        const grant = gate.grants.get(password);
        if (grant !== undefined) delete grant.blocked;
      },
      grant: (scope) => {
        const password = randomBytes(32).toString("base64url");
        gate.grants.set(password, { network: scope });
        return { password, server: serverUrl, username: USERNAME };
      },
      revoke: (password) => {
        gate.grants.delete(password);
      },
      server: serverUrl,
    };
  });
