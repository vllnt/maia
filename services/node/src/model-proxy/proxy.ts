import {
  Context,
  Data,
  Effect,
  Option,
  Redacted,
  Result,
  type Scope,
  Stream,
} from "effect";
import * as Dns from "effect/net/Dns";
import * as IpNetwork from "effect/net/IpNetwork";
import * as NetAddress from "effect/net/NetAddress";

import type { SecretRef, SecretStoreService } from "../secret-store/index.js";

/** Why the proxy refused a bind or a request. No reason carries a value. */
export type ModelProxyRefusal =
  | "blocked_address"
  | "foreign_host"
  | "invalid_upstream"
  | "key_unavailable"
  | "listen_failed"
  | "non_loopback_bind"
  | "too_many_redirects"
  | "unauthorized"
  | "unresolvable"
  | "upstream_failed";

export class ModelProxyError extends Data.TaggedError("ModelProxyError")<{
  readonly reason: ModelProxyRefusal;
}> {
  override get message(): string {
    return `The model proxy refused: ${this.reason}.`;
  }
}

export type ProxyHeaders = Readonly<Record<string, string>>;

/** One request as the listener read it; `target` is the raw request target. */
export type ProxyRequest = {
  readonly body: Uint8Array;
  readonly headers: ProxyHeaders;
  readonly method: string;
  readonly target: string;
};

export type ProxyResponse = {
  readonly body: Stream.Stream<Uint8Array, ModelProxyError>;
  readonly headers: ProxyHeaders;
  readonly status: number;
};

/** One request to the upstream, pinned to the address the proxy checked. */
export type UpstreamRequest = {
  readonly address: NetAddress.IpAddress;
  /** Empty when the request has no body. */
  readonly body: Uint8Array;
  readonly headers: ProxyHeaders;
  /** Sent as the bearer token; the transport unwraps it into the header alone. */
  readonly key: Redacted.Redacted;
  readonly method: string;
  readonly url: URL;
};

/**
 * Sends one request to the checked `address`, the URL's name staying the Host and
 * TLS server name, and never follows a redirect. The response body streams
 * until the scope closes.
 */
export class UpstreamTransport extends Context.Service<
  UpstreamTransport,
  {
    readonly send: (
      request: UpstreamRequest,
    ) => Effect.Effect<ProxyResponse, ModelProxyError, Scope.Scope>;
  }
>()("@maiaos/node/model-proxy/UpstreamTransport") {}

export type ProxyHandler = (
  request: ProxyRequest,
) => Effect.Effect<ProxyResponse, never, Scope.Scope>;

/** Serves `handle` on the address until the scope closes and answers the bound port. */
export class LoopbackListener extends Context.Service<
  LoopbackListener,
  {
    readonly serve: (
      address: NetAddress.IpAddress,
      port: number,
      handle: ProxyHandler,
    ) => Effect.Effect<number, ModelProxyError, Scope.Scope>;
  }
>()("@maiaos/node/model-proxy/LoopbackListener") {}

export type ModelProxyConfig = {
  /** The upstream key, read from the secret store on every request. */
  readonly keyRef: SecretRef;
  readonly listenHost: string;
  readonly listenPort: number;
  /** The Node's existing secret store; the proxy holds the key's reference, never its value. */
  readonly secrets: SecretStoreService;
  /** The one Session this proxy serves presents this as its bearer token. */
  readonly sessionToken: Redacted.Redacted;
  /** The Connection's base URL; the proxy reaches its host and no other. */
  readonly upstream: URL;
};

const MAXIMUM_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const HOP_BY_HOP = new Set([
  "authorization",
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-api-key",
]);
/** Ranges no predicate of `NetAddress` names: this network, shared (CGNAT), benchmarking and reserved. */
const OTHER_BLOCKED_V4 = [
  "0.0.0.0/8",
  "100.64.0.0/10",
  "192.0.0.0/24",
  "198.18.0.0/15",
  "240.0.0.0/4",
].map(IpNetwork.fromStringUnsafe);

const refuse = (reason: ModelProxyRefusal) =>
  Effect.fail(new ModelProxyError({ reason }));

const isBlockedV4 = (address: NetAddress.Ipv4Address): boolean =>
  NetAddress.isLoopback(address) ||
  NetAddress.isPrivate(address) ||
  NetAddress.isLinkLocal(address) ||
  NetAddress.isMulticast(address) ||
  NetAddress.isBroadcast(address) ||
  OTHER_BLOCKED_V4.some(IpNetwork.contains(address));

/** Loopback, private, link-local, unique-local, multicast and reserved addresses never serve as an upstream. */
export const isBlockedAddress = (address: NetAddress.IpAddress): boolean => {
  if (!NetAddress.isIpv6Address(address)) return isBlockedV4(address);
  const mapped = NetAddress.fromIpv4Mapped(address);
  if (Option.isSome(mapped)) return isBlockedV4(mapped.value);
  return (
    NetAddress.isLoopback(address) ||
    NetAddress.isUnspecified(address) ||
    NetAddress.isLinkLocal(address) ||
    NetAddress.isUniqueLocal(address) ||
    NetAddress.isMulticast(address)
  );
};

const bareHost = (url: URL) => url.hostname.replaceAll(/^\[|\]$/gu, "");

/** Resolves the host itself and admits it when every address is public; answers the first. */
const checkedAddress = Effect.fn("ModelProxy.checkedAddress")(function* (
  url: URL,
) {
  const literal = NetAddress.ipFromString(bareHost(url));
  const addresses = Result.isSuccess(literal)
    ? [literal.success]
    : yield* Dns.Dns.pipe(
        Effect.flatMap((dns) => dns.lookup(bareHost(url))),
        Effect.mapError(() => new ModelProxyError({ reason: "unresolvable" })),
      );
  const [first] = addresses;
  if (first === undefined) return yield* refuse("unresolvable");
  if (addresses.some(isBlockedAddress)) return yield* refuse("blocked_address");
  return first;
});

/** The allow-listed origin over HTTPS, and nothing else. */
const requireAllowed = (
  url: URL,
  upstream: URL,
): Effect.Effect<URL, ModelProxyError> =>
  url.protocol === "https:" &&
  url.host === upstream.host &&
  url.username === "" &&
  url.password === ""
    ? Effect.succeed(url)
    : refuse("foreign_host");

/** The upstream URL of a request target: a path under the base, or an absolute URL on the allowed host. */
const targetUrl = (target: string, upstream: URL) => {
  const base = upstream.pathname.replace(/\/+$/u, "");
  const url = Result.try(() =>
    target.startsWith("/")
      ? new URL(`${upstream.origin}${base}${target}`)
      : new URL(target),
  );
  return Result.isSuccess(url)
    ? requireAllowed(url.success, upstream)
    : refuse("foreign_host");
};

/** Compares every byte, so the time taken never tells how much of a guess matched. */
const sameSecret = (presented: string, expected: string): boolean => {
  const encoder = new TextEncoder();
  const left = encoder.encode(presented);
  const right = encoder.encode(expected);
  return (
    right.reduce(
      (difference, byte, index) => difference | (byte ^ (left[index] ?? 0)),
      left.length ^ right.length,
    ) === 0
  );
};

const authorize = (headers: ProxyHeaders, token: Redacted.Redacted) => {
  const presented = /^Bearer (?<token>\S+)$/u.exec(headers.authorization ?? "")
    ?.groups?.token;
  return presented !== undefined && sameSecret(presented, Redacted.value(token))
    ? Effect.void
    : refuse("unauthorized");
};

const forwardedHeaders = (headers: ProxyHeaders): ProxyHeaders =>
  Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !HOP_BY_HOP.has(name.toLowerCase()),
    ),
  );

type Hop = Omit<UpstreamRequest, "address">;

/** The next hop of a redirect on the allowed host; fetch's rule turns a 303, or a 301 or 302 after a POST, into a GET without a body. */
const nextHop = (hop: Hop, response: ProxyResponse, upstream: URL) => {
  const next = Result.try(
    () => new URL(response.headers.location ?? "", hop.url),
  );
  if (Result.isFailure(next)) return refuse("foreign_host");
  const asGet =
    response.status === 303 ||
    ((response.status === 301 || response.status === 302) &&
      hop.method === "POST");
  return requireAllowed(next.success, upstream).pipe(
    Effect.map((url): Hop =>
      asGet
        ? { ...hop, body: new Uint8Array(), method: "GET", url }
        : { ...hop, url },
    ),
  );
};

/** Sends one hop to its checked address and follows at most `left` redirects, checking each target again. */
const follow = (
  hop: Hop,
  upstream: URL,
  left: number,
): Effect.Effect<
  ProxyResponse,
  ModelProxyError,
  Dns.Dns | Scope.Scope | UpstreamTransport
> =>
  checkedAddress(hop.url).pipe(
    Effect.flatMap((address) =>
      UpstreamTransport.use((transport) => transport.send({ ...hop, address })),
    ),
    Effect.flatMap((response) => {
      const location = response.headers.location;
      if (!REDIRECTS.has(response.status) || location === undefined)
        return Effect.succeed(response);
      if (left === 0) return refuse("too_many_redirects");
      return nextHop(hop, response, upstream).pipe(
        Effect.flatMap((next) => follow(next, upstream, left - 1)),
      );
    }),
  );

const STATUS_OF: Readonly<Record<ModelProxyRefusal, number>> = {
  ["blocked_address"]: 403,
  ["foreign_host"]: 403,
  ["invalid_upstream"]: 500,
  ["key_unavailable"]: 502,
  ["listen_failed"]: 500,
  ["non_loopback_bind"]: 500,
  ["too_many_redirects"]: 502,
  unauthorized: 401,
  unresolvable: 502,
  ["upstream_failed"]: 502,
};

const refusalResponse = (reason: ModelProxyRefusal): ProxyResponse => ({
  body: Stream.make(new TextEncoder().encode(`{"error":"${reason}"}`)),
  headers: { ["content-type"]: "application/json" },
  status: STATUS_OF[reason],
});

/**
 * Forwards one request: the Session's bearer token, the allow-listed host,
 * a public address resolved here and pinned for the connection, the key read
 * from the secret store now, and the same checks on every redirect target.
 */
const forward = Effect.fn("ModelProxy.forward")(function* (
  config: ModelProxyConfig,
  request: ProxyRequest,
) {
  yield* authorize(request.headers, config.sessionToken);
  const key = yield* config.secrets
    .get(config.keyRef)
    .pipe(
      Effect.mapError(() => new ModelProxyError({ reason: "key_unavailable" })),
    );
  const url = yield* targetUrl(request.target, config.upstream);
  const hop: Hop = {
    body: request.body,
    headers: forwardedHeaders(request.headers),
    key,
    method: request.method,
    url,
  };
  const response = yield* follow(hop, config.upstream, MAXIMUM_REDIRECTS);
  return { ...response, headers: forwardedHeaders(response.headers) };
});

/** The handler the listener runs per request; it holds no state between requests. */
export const makeHandler = (
  config: ModelProxyConfig,
): Effect.Effect<ProxyHandler, never, Dns.Dns | UpstreamTransport> =>
  Effect.map(
    Effect.context<Dns.Dns | UpstreamTransport>(),
    (context) => (request) =>
      forward(config, request).pipe(
        Effect.catchTag("ModelProxyError", ({ reason }) =>
          Effect.logWarning("model proxy refused a request").pipe(
            Effect.annotateLogs({ reason }),
            Effect.as(refusalResponse(reason)),
          ),
        ),
        Effect.provideContext(context),
      ),
  );

/**
 * Starts the proxy on a loopback IP literal and an HTTPS upstream, or fails
 * with a typed refusal before anything listens. Answers the bound port; the
 * listener stops when the scope closes.
 */
export const serveModelProxy = Effect.fn("ModelProxy.serve")(function* (
  config: ModelProxyConfig,
) {
  const host = NetAddress.ipFromString(
    config.listenHost.replaceAll(/^\[|\]$/gu, ""),
  );
  if (Result.isFailure(host) || !NetAddress.isLoopback(host.success))
    return yield* refuse("non_loopback_bind");
  if (
    config.upstream.protocol !== "https:" ||
    config.upstream.username !== "" ||
    config.upstream.password !== ""
  )
    return yield* refuse("invalid_upstream");
  const handle = yield* makeHandler(config);
  const listener = yield* LoopbackListener;
  return yield* listener.serve(host.success, config.listenPort, handle);
});
