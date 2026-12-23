import { Effect, Exit, Redacted, Result, Scope, Stream } from "effect";
import type * as Dns from "effect/net/Dns";

import {
  checkedAddress,
  type Destination,
  refuse,
  requireAllowed,
} from "./destination.js";
import {
  type ModelProxyError,
  type ModelProxyRefusal,
  type ProxyHeaders,
  type ProxyResponse,
  type UpstreamRequest,
  UpstreamTransport,
} from "./exchange.js";

export const MAXIMUM_REDIRECTS = 5;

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

export const authorize = (headers: ProxyHeaders, token: Redacted.Redacted) => {
  const presented = /^Bearer (?<token>\S+)$/u.exec(headers.authorization ?? "")
    ?.groups?.token;
  return presented !== undefined && sameSecret(presented, Redacted.value(token))
    ? Effect.void
    : refuse("unauthorized");
};

export const forwardedHeaders = (headers: ProxyHeaders): ProxyHeaders =>
  Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !HOP_BY_HOP.has(name.toLowerCase()),
    ),
  );

export type Hop = Omit<UpstreamRequest, "address">;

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
export const follow = (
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

export const refusalResponse = (reason: ModelProxyRefusal): ProxyResponse => ({
  body: Stream.make(new TextEncoder().encode(`{"error":"${reason}"}`)),
  headers: { ["content-type"]: "application/json" },
  status: STATUS_OF[reason],
});
