import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  isReachBind,
  MAX_NODE_API_HEADER_BYTES,
  MAX_NODE_API_HEADER_COUNT,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_LOOPBACK_HOST,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "@maiaos/protocol";
import { Context, Effect, Layer, Option, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../errors/index.js";

import {
  makeNodeApiHeaderDeadline,
  makeNodeApiPipelineRejectionHandler,
  makeNodeApiSlots,
} from "./http/index.js";
import {
  type ListenerBind,
  makeHttpHandler,
  type NodeApiServerInput,
  type RequestAdmission,
} from "./http-routes/index.js";
import {
  closeRuntime,
  installRuntimeHandlers,
  listenHttpServer,
  type RuntimeServer,
} from "./listener/index.js";
import { makeNodeApiObservationWebSocket } from "./observation/index.js";
import { makePanelTickets } from "./panel/index.js";
import type { NodeApiReachBind } from "./reach-bind/index.js";
import { makeNodeApiWorkers } from "./workers.js";

export type {
  CoordinatedTarget,
  NodeApiServerInput,
} from "./http-routes/index.js";

const MAX_CONNECTIONS = 10;
// A socket past MAX_CONNECTIONS still reaches admission and gets a `saturated`
// answer. The listener drops a socket past this physical cap without one.
const MAX_SOCKETS = MAX_CONNECTIONS + 4;

export type NodeApiServerResource = {
  readonly origin: string;
};

export const NODE_API_MAX_CONNECTIONS = MAX_CONNECTIONS;

const LOOPBACK_BIND: ListenerBind = {
  host: NODE_API_LOOPBACK_HOST,
  port: 0,
  reach: false,
};

const makeHttpServer = (
  input: NodeApiServerInput,
  admission: RequestAdmission,
  bind: ListenerBind,
): Server => {
  const server = createServer(
    {
      maxHeaderSize: MAX_NODE_API_HEADER_BYTES,
      requireHostHeader: true,
    },
    makeHttpHandler(input, admission, bind),
  );
  server.headersTimeout = 5000;
  server.maxConnections = MAX_SOCKETS;
  server.maxHeadersCount = MAX_NODE_API_HEADER_COUNT;
  // Later pipelined operations must not execute behind an undeliverable response.
  server.maxRequestsPerSocket = 1;
  server.requestTimeout = 5000;
  return server;
};

const makeWebSocketServer = (
  webSocketConstructor: typeof NodeWS.WebSocket,
): NodeWS.WebSocketServer =>
  new NodeWS.WebSocketServer({
    autoPong: false,
    clientTracking: false,
    handleProtocols: (protocols) =>
      protocols.has(NODE_API_WEBSOCKET_PROTOCOL)
        ? NODE_API_WEBSOCKET_PROTOCOL
        : false,
    maxPayload: MAX_NODE_API_OBSERVATION_FRAME_BYTES,
    noServer: true,
    perMessageDeflate: false,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- ws defines this constructor option name.
    WebSocket: webSocketConstructor,
  });

const makeAdmission = Effect.gen(function* () {
  const workers = yield* makeNodeApiWorkers;
  const slots = yield* makeNodeApiSlots(MAX_CONNECTIONS, MAX_SOCKETS);
  return {
    ...workers,
    ...slots,
    dropPipeline: yield* makeNodeApiPipelineRejectionHandler,
    headers: yield* makeNodeApiHeaderDeadline,
    panelTickets: makePanelTickets(),
    unarySockets: new WeakSet<Socket>(),
  } satisfies RequestAdmission;
});

type ServedListener = NodeApiServerResource & { readonly port: number };

/** One listener with its own admission, so a flood on one never takes another's connection slots. */
const serve = Effect.fn("NodeApiServer.serve")(function* (
  input: NodeApiServerInput,
  bind: ListenerBind,
): Effect.fn.Return<ServedListener, NodeRuntimeError, Scope.Scope> {
  const admission = yield* makeAdmission;
  const runtime: RuntimeServer = {
    httpServer: makeHttpServer(input, admission, bind),
    sockets: new Set<Socket>(),
    webSockets: new Set<NodeWS.WebSocket>(),
    webSocketServer: makeWebSocketServer(
      yield* makeNodeApiObservationWebSocket,
    ),
  };
  yield* Effect.acquireRelease(
    installRuntimeHandlers({ admission, bind, input, runtime }),
    () =>
      closeRuntime({
        awaitIdle: admission.awaitIdle,
        forceTeardown: admission.forceTeardown,
        requestForce: input.requestForce,
        runtime,
      }),
  );
  const port = yield* listenHttpServer(runtime.httpServer, bind);
  return { origin: `http://${bind.host}:${String(port)}`, port };
});

/**
 * The loopback listener. It serves on the port it stored last time, so the
 * origin survives a restart. When another process holds that port, it serves
 * on a free one, says the origin changed and stores the new port. A stored
 * port that fails to bind never fails the start; a listener that cannot bind
 * any port still does.
 */
const acquire = Effect.fn("NodeApiServer.acquire")(function* (
  input: NodeApiServerInput,
) {
  const store = input.loopbackPort;
  const previous =
    store === undefined ? undefined : Option.getOrUndefined(yield* store.read);
  const server = yield* serve(input, {
    ...LOOPBACK_BIND,
    ...(previous === undefined ? {} : { preferredPort: previous }),
  });
  if (previous !== undefined && previous !== server.port) {
    yield* Effect.logWarning(
      "maia.node.origin_changed",
      new Map<string, unknown>([
        ["origin", server.origin],
        ["previousPort", previous],
      ]),
    );
  }
  if (store !== undefined && previous !== server.port) {
    yield* store.write(server.port);
  }
  yield* Effect.logInfo(
    "maia.node.http_ready",
    new Map<string, unknown>([["origin", server.origin]]),
  );
  return server;
});

/**
 * The private-network listener (D-230), a second scoped resource beside the
 * loopback one. A bind outside the policy fails before any socket opens. Closing
 * the scope closes the listener and never asks the Node to force-stop.
 */
const acquireReach = Effect.fn("NodeApiServer.acquireReach")(function* (
  input: NodeApiServerInput,
  reach: NodeApiReachBind,
) {
  if (!isReachBind(reach)) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The Node API reach bind must be a private IPv4 address with a port from 1024 to 65535.",
      ),
    );
  }
  const server = yield* serve(
    { ...input, requestForce: Effect.void },
    { host: reach.address, port: reach.port, reach: true },
  );
  yield* Effect.logInfo("maia.node.reach_ready");
  return server;
});

export class NodeApiServer extends Context.Service<
  NodeApiServer,
  {
    readonly acquire: typeof acquire;
    readonly acquireReach: typeof acquireReach;
  }
>()("@maiaos/node/runtime/NodeApiServer") {
  static readonly layer = Layer.succeed(
    NodeApiServer,
    NodeApiServer.of({ acquire, acquireReach }),
  );
}
