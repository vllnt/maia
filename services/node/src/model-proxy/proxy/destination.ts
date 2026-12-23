import { Effect, Option, Result } from "effect";
import * as Dns from "effect/net/Dns";
import * as IpNetwork from "effect/net/IpNetwork";
import * as NetAddress from "effect/net/NetAddress";

import {
  type ModelProxyConfig,
  ModelProxyError,
  type ModelProxyRefusal,
} from "./exchange.js";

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

export const refuse = (reason: ModelProxyRefusal) =>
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
export const isLoopbackUrl = (url: URL): boolean => {
  const literal = NetAddress.ipFromString(bareHost(url));
  return Result.isSuccess(literal)
    ? NetAddress.isLoopback(literal.success)
    : url.hostname === "localhost";
};

/**
 * Where a request may go: the upstream's host, and loopback addresses when
 * the configuration admits a loopback upstream and the upstream is one.
 */
export type Destination = {
  readonly loopback: boolean;
  readonly upstream: URL;
};

export const destinationOf = (config: ModelProxyConfig): Destination => ({
  loopback:
    config.allowLoopbackUpstream === true && isLoopbackUrl(config.upstream),
  upstream: config.upstream,
});

/**
 * Resolves the host itself and admits it when every address is public, or,
 * for a loopback destination, when every address is loopback; answers the first.
 */
export const checkedAddress = Effect.fn("ModelProxy.checkedAddress")(function* (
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
export const requireAllowed = (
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
export const targetUrl = (target: string, destination: Destination) => {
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
