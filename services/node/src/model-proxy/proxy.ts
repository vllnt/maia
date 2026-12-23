import { Context, Effect, Result, Scope } from "effect";
import type * as Dns from "effect/net/Dns";
import * as NetAddress from "effect/net/NetAddress";

import {
  authorize,
  destinationOf,
  follow,
  forwardedHeaders,
  type Hop,
  isLoopbackUrl,
  LoopbackListener,
  MAXIMUM_REDIRECTS,
  type ModelProxyConfig,
  ModelProxyError,
  type ProxyHandler,
  type ProxyRequest,
  refusalResponse,
  refuse,
  targetUrl,
  type UpstreamTransport,
} from "./proxy/index.js";
export {
  LoopbackListener,
  type ModelProxyConfig,
  ModelProxyError,
  type ModelProxyRefusal,
  type ProxyHandler,
  type ProxyHeaders,
  type ProxyRequest,
  type ProxyResponse,
  type UpstreamRequest,
  UpstreamTransport,
} from "./proxy/index.js";
export { isBlockedAddress } from "./proxy/index.js";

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
