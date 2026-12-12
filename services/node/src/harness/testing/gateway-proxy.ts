import { createHash, randomBytes } from "node:crypto";

import * as NodeDns from "@effect/platform-node-shared/NodeDns";
import { isLoopbackGatewayBaseUrl } from "@maiaos/protocol";
import { Effect, Layer, Redacted } from "effect";

import {
  nodeLoopbackListener,
  nodeUpstreamTransport,
  serveModelProxy,
} from "../../model-proxy/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { gatewayKeyRef } from "../../secret-store/index.js";
import { makeMemorySecretStore } from "../../testing/memory-secret-store.js";
import type { GatewayProxy, GatewayProxyRequest } from "../gateway/index.js";

const upstreamLayers = Layer.mergeAll(
  NodeDns.layer,
  nodeLoopbackListener,
  nodeUpstreamTransport,
);

/** The real model proxy library on a fresh loopback port, in the caller's scope. */
const serveInProcess = (
  { access, connection }: GatewayProxyRequest,
  token: string,
) =>
  Effect.gen(function* () {
    const secrets = makeMemorySecretStore();
    const keyRef = gatewayKeyRef(connection.connectionId);
    yield* secrets.put(keyRef, access.key);
    return yield* serveModelProxy({
      allowLoopbackUpstream: isLoopbackGatewayBaseUrl(access.baseUrl),
      keyRef,
      listenHost: "127.0.0.1",
      listenPort: 0,
      secrets,
      sessionToken: Redacted.make(token),
      upstream: new URL(access.baseUrl),
    }).pipe(Effect.provideContext(yield* Layer.build(upstreamLayers)));
  }).pipe(
    Effect.mapError(({ message }) =>
      makeNodeRuntimeError("transport_failed", message),
    ),
  );

/** How the stand-in executors log the credential their launch gave them. */
export const tokenDigest = (value: string): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

/** The real proxy library in process, recording each request and the token it minted. */
export const makeInProcessGatewayProxy = (
  lost: Effect.Effect<never, NodeRuntimeError> = Effect.never,
) => {
  const requests: GatewayProxyRequest[] = [];
  const tokens: string[] = [];
  const proxy: GatewayProxy = (request) => {
    requests.push(request);
    const token = randomBytes(32).toString("base64url");
    tokens.push(token);
    return Effect.map(serveInProcess(request, token), (port) => ({
      baseUrl: `http://127.0.0.1:${String(port)}`,
      lost,
      token: Redacted.make(token),
    }));
  };
  return { proxy, requests, tokens };
};

/** A proxy no Session of the test may start: a vendor or host Session fails if it does. */
export const forbiddenGatewayProxy: GatewayProxy = () =>
  Effect.die("A Session without a gateway Connection started a model proxy.");

/** The gateway itself, as a launch made before the proxy: the replay fixtures hold such launches. */
export const directGatewayProxy: GatewayProxy = ({ access }) =>
  Effect.succeed({
    baseUrl: access.baseUrl,
    lost: Effect.never,
    token: access.key,
  });
