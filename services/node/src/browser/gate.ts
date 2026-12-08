import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

import type { BrowserNetworkScope } from "@maiaos/protocol";
import { Effect } from "effect";

import { admitsAddresses, isPrivateAddress } from "./address.js";

/**
 * Why the gate refused a connection: an address the scope excludes, a name
 * that resolves to none, a scheme other than http, or a port the Node's own
 * browsers listen on.
 */
export type BrowserRefusal =
  "node_port" | "private_address" | "scheme" | "unresolved";

/**
 * How the gate reaches the network: the addresses a host name resolves to,
 * which the policy checks, and the address it then dials. A test maps a
 * name to a public address and dials loopback; production dials what it
 * checked, so a second resolution can never swap the address (no DNS
 * rebinding).
 */
export type BrowserNetwork = {
  readonly dial: (address: string) => string;
  readonly lookup: (host: string) => Effect.Effect<readonly string[]>;
};

export const systemBrowserNetwork: BrowserNetwork = {
  dial: (address) => address,
  lookup: (host) =>
    Effect.tryPromise(() =>
      dnsLookup(host, { all: true, order: "verbatim" }),
    ).pipe(
      Effect.map((found) => found.map(({ address }) => address)),
      Effect.orElseSucceed((): readonly string[] => []),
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
 * admits a host when every address fits the context's network scope and
 * dials the address it checked. Redirects, subresources, WebSockets and
 * TLS tunnels all pass through it, so none reach a refused address.
 */
export type BrowserProxy = {
  /** Admits `host` for `network`, or names why not. */
  readonly admit: (
    host: string,
    network: BrowserNetworkScope,
  ) => Effect.Effect<string, BrowserRefusal>;
  /** What the gate last refused the context with this credential, since the last clear. */
  readonly blocked: (password: string) => Grant["blocked"];
  readonly clearBlocked: (password: string) => void;
  readonly grant: (network: BrowserNetworkScope) => BrowserProxyCredential;
  readonly release: (port: number) => void;
  /** Refuses `port` on every private address while a Session's browser listens on it, until its release. */
  readonly reserve: (port: number) => void;
  readonly revoke: (password: string) => void;
};

export const PROXY_USERNAME = "maia";

/** `[::1]` → `::1`; a name stays unchanged. */
const bareHost = (host: string): string =>
  host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

/** `example.com:443` or `[::1]:443`, split at the last colon outside brackets. */
export const splitAuthority = (
  authority: string,
): undefined | { readonly host: string; readonly port: number } => {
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
  return decoded.startsWith(`${PROXY_USERNAME}:`)
    ? decoded.slice(PROXY_USERNAME.length + 1)
    : undefined;
};

export type Admission =
  | { readonly address: string; readonly admitted: true }
  | { readonly admitted: false; readonly reason: BrowserRefusal };

/** The gate's state: one grant per browser credential, the browsers' own ports, and how it resolves a host. */
export type Gate = {
  readonly grants: Map<string, Grant>;
  readonly network: BrowserNetwork;
  readonly reserved: Set<number>;
};

export const makeGate = (network: BrowserNetwork): Gate => ({
  grants: new Map(),
  network,
  reserved: new Set(),
});

/** The grant a `Proxy-Authorization` header names, if any. */
export const grantOf = (
  gate: Gate,
  header: string | undefined,
): Grant | undefined => gate.grants.get(passwordOf(header) ?? "");

/** Whether `port` on one of `addresses` is a port the Node's own browsers listen on. */
const reservedTarget = (
  gate: Gate,
  addresses: readonly string[],
  port: number | undefined,
): boolean =>
  port !== undefined &&
  gate.reserved.has(port) &&
  addresses.some((address) => isPrivateAddress(address));

/** Resolves `host` once and admits it when every address fits `scope` and none is a browser's own port. */
export const resolveHost = (
  gate: Gate,
  target: { readonly host: string; readonly port?: number },
  scope: BrowserNetworkScope,
): Effect.Effect<Admission> => {
  const name = bareHost(target.host);
  const addresses =
    isIP(name) === 0 ? gate.network.lookup(name) : Effect.succeed([name]);
  return Effect.map(addresses, (found): Admission => {
    const [first] = found;
    if (first === undefined) return { admitted: false, reason: "unresolved" };
    if (!admitsAddresses(scope, found))
      return { admitted: false, reason: "private_address" };
    return reservedTarget(gate, found, target.port)
      ? { admitted: false, reason: "node_port" }
      : { address: gate.network.dial(first), admitted: true };
  });
};

/** Records what the gate refused the context with this grant. */
export const recordRefusal = (
  grant: Grant,
  host: string,
  reason: BrowserRefusal,
): void => {
  grant.blocked = { host: bareHost(host), reason };
};

/** The browser host's view of a gate served at `serverUrl`. */
export const proxyOf = (gate: Gate, serverUrl: string): BrowserProxy => ({
  admit: (host, scope) =>
    Effect.flatMap(resolveHost(gate, { host }, scope), (admission) =>
      admission.admitted
        ? Effect.succeed(admission.address)
        : Effect.fail(admission.reason),
    ),
  blocked: (password) => gate.grants.get(password)?.blocked,
  clearBlocked: (password) => {
    const grant = gate.grants.get(password);
    if (grant !== undefined) delete grant.blocked;
  },
  grant: (scope) => {
    const password = randomBytes(32).toString("base64url");
    gate.grants.set(password, { network: scope });
    return { password, server: serverUrl, username: PROXY_USERNAME };
  },
  release: (port) => {
    gate.reserved.delete(port);
  },
  reserve: (port) => {
    gate.reserved.add(port);
  },
  revoke: (password) => {
    gate.grants.delete(password);
  },
});
