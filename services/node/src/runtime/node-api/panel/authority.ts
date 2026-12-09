import type { IncomingMessage } from "node:http";

import { NODE_API_WEBSOCKET_PROTOCOL } from "@maiaos/protocol";

import { hasSafeHeaders, singleHeader } from "../http/index.js";

const HTTPS_SCHEME = "https://";

/**
 * One origin a panel request may belong to: the Host it names and the Origin a
 * browser sends from there. The listener's own address is one. The configured
 * HTTPS origin, when there is one, is the other, and `secure` marks it: its
 * browser reached the panel over HTTPS, so its cookie is `Secure`. `kind` names
 * the authority in traces, which never carry the configured origin itself.
 */
export type PanelAuthority = {
  readonly host: string;
  readonly kind: "configured" | "own";
  readonly origin: string;
  readonly secure: boolean;
};

/** The authorities a listener on `bindHost:port` admits: its own, then the configured origin when there is one. */
const panelAuthorities = (
  own: string,
  configuredOrigin: string | undefined,
): readonly PanelAuthority[] => [
  { host: own, kind: "own", origin: `http://${own}`, secure: false },
  ...(configuredOrigin === undefined
    ? []
    : [
        {
          host: configuredOrigin.slice(HTTPS_SCHEME.length),
          kind: "configured" as const,
          origin: configuredOrigin,
          secure: true,
        },
      ]),
];

/** What the listener contributes: its bound host and the operator's configured origin, if any. */
export type PanelListenerAuthority = {
  readonly bindHost: string;
  readonly configuredOrigin?: string | undefined;
  readonly originRequired: boolean;
};

/**
 * The authority a panel request belongs to, if any. The socket is the
 * listener's own (a reverse proxy on this machine connects to it), and the
 * Host and the Origin both name the same authority, byte for byte, so a
 * request that pairs one authority's Host with the other's Origin belongs to
 * neither. Forwarding headers are never read: the Host the proxy passes on is
 * the one a browser of the configured origin sent. `originRequired` is false
 * for a page or a file, which a navigation fetches without an Origin.
 */
export const panelAuthority = (
  request: IncomingMessage,
  { bindHost, configuredOrigin, originRequired }: PanelListenerAuthority,
): PanelAuthority | undefined => {
  const { localAddress, localPort } = request.socket;
  if (localAddress !== bindHost || localPort === undefined) return undefined;
  const host = singleHeader(request, "host");
  const noOrigin =
    request.headersDistinct.origin === undefined && !originRequired;
  return panelAuthorities(
    `${bindHost}:${String(localPort)}`,
    configuredOrigin,
  ).find(
    (authority) =>
      authority.host === host &&
      (noOrigin || singleHeader(request, "origin") === authority.origin),
  );
};

export const requestedWebSocketProtocols = (request: IncomingMessage) =>
  (singleHeader(request, "sec-websocket-protocol") ?? "")
    .split(",")
    .map((value) => value.trim());

/** The upgrade's shape: the Host and Origin of one admitted authority, GET and the observation protocol. */
export const validPanelUpgrade = (
  request: IncomingMessage,
  bindHost: string,
  configuredOrigin?: string,
): boolean =>
  hasSafeHeaders(request) &&
  panelAuthority(request, {
    bindHost,
    configuredOrigin,
    originRequired: true,
  }) !== undefined &&
  request.method === "GET" &&
  requestedWebSocketProtocols(request).includes(NODE_API_WEBSOCKET_PROTOCOL);
