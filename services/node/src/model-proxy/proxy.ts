import {
  Context,
  Data,
  Effect,
  Exit,
  Option,
  Redacted,
  Result,
  Scope,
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
  /**
   * Admits an upstream on this host's loopback (`localhost`, `127.0.0.0/8` or
   * `[::1]`, over http or https): a gateway the Node reaches locally (D-356).
   * Requests then go to that exact origin and loopback addresses alone. Off
   * by default, and a remote upstream never turns it on.
   */
  readonly allowLoopbackUpstream?: boolean;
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
/**
 * The same destinations the webhook policy refuses: this network, private,
 * shared (CGNAT, with its metadata address), loopback, link-local metadata,
 * the IETF and documentation blocks, 6to4 relay, benchmarking, multicast and
 * reserved.
 */
const BLOCKED_V4 = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/23",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
].map(IpNetwork.fromStringUnsafe);
/** Public IPv6 lies inside global unicast and outside its special-purpose blocks. */
const GLOBAL_UNICAST = IpNetwork.fromStringUnsafe("2000::/3");
const SPECIAL_V6 = ["2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"].map(
  IpNetwork.fromStringUnsafe,
);

const refuse = (reason: ModelProxyRefusal) =>
  Effect.fail(new ModelProxyError({ reason }));

const isPublicV6 = (address: NetAddress.Ipv6Address): boolean =>
  IpNetwork.contains(GLOBAL_UNICAST, address) &&
  !SPECIAL_V6.some(IpNetwork.contains(address));

/**
 * Blocks every address the webhook address policy does not class public. An
 * IPv4-mapped address counts as its IPv4 address; the policy blocks any other
 * IPv6 address outside public global unicast, NAT64, IPv4-compatible and
 * site-local among them.
 */
export const isBlockedAddress = (address: NetAddress.IpAddress): boolean => {
  if (!NetAddress.isIpv6Address(address))
    return BLOCKED_V4.some(IpNetwork.contains(address));
  const mapped = NetAddress.fromIpv4Mapped(address);
  if (Option.isSome(mapped)) return isBlockedAddress(mapped.value);
  return !isPublicV6(address);
};

const bareHost = (url: URL) => url.hostname.replaceAll(/^\[|\]$/gu, "");

/** `localhost` or a loopback IP literal. */
const isLoopbackUrl = (url: URL): boolean => {
  const literal = NetAddress.ipFromString(bareHost(url));
  return Result.isSuccess(literal)
    ? NetAddress.isLoopback(literal.success)
    : url.hostname === "localhost";
};

/**
 * Where a request may go: the upstream's host, and loopback addresses when
 * the configuration admits a loopback upstream and the upstream is one.
 */
type Destination = { readonly loopback: boolean; readonly upstream: URL };

const destinationOf = (config: ModelProxyConfig): Destination => ({
  loopback:
    config.allowLoopbackUpstream === true && isLoopbackUrl(config.upstream),
  upstream: config.upstream,
});

/**
 * Resolves the host itself and admits it when every address is public, or,
 * for a loopback destination, when every address is loopback; answers the first.
 */
const checkedAddress = Effect.fn("ModelProxy.checkedAddress")(function* (
  url: URL,
  loopback: boolean,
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
  const admitted = loopback
    ? NetAddress.isLoopback
    : (address: NetAddress.IpAddress) => !isBlockedAddress(address);
  if (!addresses.every(admitted)) return yield* refuse("blocked_address");
  return first;
});

/** The allow-listed host over HTTPS, or a loopback destination's exact origin, and nothing else. */
const requireAllowed = (
  url: URL,
  { loopback, upstream }: Destination,
): Effect.Effect<URL, ModelProxyError> =>
  url.protocol === (loopback ? upstream.protocol : "https:") &&
  url.host === upstream.host &&
  url.username === "" &&
  url.password === ""
    ? Effect.succeed(url)
    : refuse("foreign_host");

/** The upstream URL of a request target: a path under the base, or an absolute URL on the allowed host. */
const targetUrl = (target: string, destination: Destination) => {
  const { upstream } = destination;
  const base = upstream.pathname.replace(/\/+$/u, "");
  const url = Result.try(() =>
    target.startsWith("/")
      ? new URL(`${upstream.origin}${base}${target}`)
      : new URL(target),
  );
  return Result.isSuccess(url)
    ? requireAllowed(url.success, destination)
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
const nextHop = (hop: Hop, response: ProxyResponse, allowed: Destination) => {
  const next = Result.try(
    () => new URL(response.headers.location ?? "", hop.url),
  );
  if (Result.isFailure(next)) return refuse("foreign_host");
  const asGet =
    response.status === 303 ||
    ((response.status === 301 || response.status === 302) &&
      hop.method === "POST");
  return requireAllowed(next.success, allowed).pipe(
    Effect.map((url): Hop =>
      asGet
        ? { ...hop, body: new Uint8Array(), method: "GET", url }
        : { ...hop, url },
    ),
  );
};

/** Sends one hop to its checked address in a scope of its own. */
const sendHop = Effect.fn("ModelProxy.sendHop")(function* (
  hop: Hop,
  loopback: boolean,
) {
  const address = yield* checkedAddress(hop.url, loopback);
  const scope = yield* Scope.fork(yield* Effect.scope);
  const response = yield* UpstreamTransport.use((transport) =>
    transport.send({ ...hop, address }),
  ).pipe(Scope.provide(scope));
  return { response, scope };
});

/**
 * Follows at most `left` redirects, checking each target again. A redirect's
 * scope closes, releasing its connection, before the next hop or a refusal;
 * the final response alone stays open, bound to the request's scope, to stream.
 */
const follow = (
  hop: Hop,
  destination: Destination,
  left: number,
): Effect.Effect<
  ProxyResponse,
  ModelProxyError,
  Dns.Dns | Scope.Scope | UpstreamTransport
> =>
  sendHop(hop, destination.loopback).pipe(
    Effect.flatMap(({ response, scope }) => {
      if (
        !REDIRECTS.has(response.status) ||
        response.headers.location === undefined
      )
        return Effect.succeed(response);
      return Scope.close(scope, Exit.void).pipe(
        Effect.andThen(
          left === 0
            ? refuse("too_many_redirects")
            : nextHop(hop, response, destination),
        ),
        Effect.flatMap((next) => follow(next, destination, left - 1)),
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
  const destination = destinationOf(config);
  const url = yield* targetUrl(request.target, destination);
  const hop: Hop = {
    body: request.body,
    headers: forwardedHeaders(request.headers),
    key,
    method: request.method,
    url,
  };
  const response = yield* follow(hop, destination, MAXIMUM_REDIRECTS);
  return { ...response, headers: forwardedHeaders(response.headers) };
});

/**
 * The handler the listener runs per request; it holds no state between
 * requests. It provides the services of its maker but not the maker's
 * scope, so each request's own scope owns its upstream connections and
 * releases them when that request ends.
 */
export const makeHandler = (
  config: ModelProxyConfig,
): Effect.Effect<ProxyHandler, never, Dns.Dns | UpstreamTransport> =>
  Effect.map(Effect.context<Dns.Dns | UpstreamTransport>(), (context) => {
    const services = Context.omit(Scope.Scope)(context);
    return (request) =>
      forward(config, request).pipe(
        Effect.catchTag("ModelProxyError", ({ reason }) =>
          Effect.logWarning("model proxy refused a request").pipe(
            Effect.annotateLogs({ reason }),
            Effect.as(refusalResponse(reason)),
          ),
        ),
        Effect.provideContext(services),
      );
  });

/**
 * An upstream without credentials over HTTPS, or, when the configuration
 * admits one, a loopback upstream over http or https.
 */
const isValidUpstream = (config: ModelProxyConfig): boolean => {
  const { allowLoopbackUpstream, upstream } = config;
  if (upstream.username !== "" || upstream.password !== "") return false;
  return allowLoopbackUpstream === true
    ? isLoopbackUrl(upstream) &&
        (upstream.protocol === "http:" || upstream.protocol === "https:")
    : upstream.protocol === "https:";
};

/**
 * Starts the proxy on a loopback IP literal and an HTTPS upstream, or a
 * loopback upstream when the configuration admits one, or fails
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
  if (!isValidUpstream(config)) return yield* refuse("invalid_upstream");
  const handle = yield* makeHandler(config);
  const listener = yield* LoopbackListener;
  return yield* listener.serve(host.success, config.listenPort, handle);
});
