import {
  Context,
  Data,
  type Effect,
  type Redacted,
  type Scope,
  type Stream,
} from "effect";
import type * as NetAddress from "effect/net/NetAddress";

import type {
  SecretRef,
  SecretStoreService,
} from "../../secret-store/index.js";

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
