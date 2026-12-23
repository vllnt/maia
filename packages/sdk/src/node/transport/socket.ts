import {
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_OBSERVATION_PATH,
  NODE_API_WEBSOCKET_PROTOCOL,
  type NodeApiEndpoint,
  nodeApiEndpointSchema,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { resolveCredential } from "../http/index.js";

import { observationError } from "./close.js";
import type {
  NodeApiObservationOptions,
  WebSocketEvent,
  WebSocketFactory,
} from "./options.js";

export type StreamFrame = {
  readonly correlationId: string;
  readonly terminal: boolean;
};

/** One subscription the observation socket serves, with its own frame contract. */
export type StreamContract<TFrame extends StreamFrame> = {
  readonly decode: (value: unknown) => TFrame;
  readonly subscribe: (token: string) => { readonly messageId: string };
};

const decodeJsonFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const defaultWebSocketFactory: WebSocketFactory = (url, protocols) => {
  const webSocketConstructor = globalThis.WebSocket;
  if (webSocketConstructor === undefined) {
    throw new TypeError("No WebSocket implementation is available.");
  }
  return new webSocketConstructor(url, [...protocols]);
};

const webSocketUrl = (endpoint: NodeApiEndpoint): string =>
  `${endpoint.origin.replace(/^http(s?):/u, "ws$1:")}${NODE_API_OBSERVATION_PATH}`;

export type SocketOptions = Omit<NodeApiObservationOptions, "subscribe">;

const parseObservationEndpoint = (options: SocketOptions) =>
  Effect.try({
    catch: (error) =>
      observationError(
        "The Maia Node API observation endpoint is invalid.",
        error,
      ),
    try: () => nodeApiEndpointSchema.parse(options.endpoint),
  });

export const authenticateSubscribe = Effect.fn(
  "NodeApiObservation.authenticate",
)(function* <TFrame extends StreamFrame>(
  options: SocketOptions,
  contract: StreamContract<TFrame>,
) {
  const token = yield* resolveCredential(options.credential).pipe(
    Effect.mapError((error) =>
      observationError(
        "The Maia Node API observation credential is unavailable.",
        error,
      ),
    ),
  );
  return yield* Effect.try({
    catch: (error) =>
      observationError(
        "The Maia Node API observation request is invalid.",
        error,
      ),
    try: () => contract.subscribe(token),
  });
});

const openObservationSocket = Effect.fn("NodeApiObservation.open")(function* (
  options: SocketOptions,
) {
  const endpoint = yield* parseObservationEndpoint(options);
  return yield* Effect.try({
    catch: (error) =>
      observationError(
        "The Maia Node API observation connection could not be opened.",
        error,
      ),
    try: () =>
      (options.webSocketFactory ?? defaultWebSocketFactory)(
        webSocketUrl(endpoint),
        [NODE_API_WEBSOCKET_PROTOCOL],
      ),
  });
});

export const decodeObservationFrame = <TFrame extends StreamFrame>(
  event: WebSocketEvent,
  correlationId: string,
  decode: (value: unknown) => TFrame,
): TFrame => {
  if (typeof event.data !== "string") {
    throw new TypeError("Observation frames must be text.");
  }
  if (
    new TextEncoder().encode(event.data).byteLength >
    MAX_NODE_API_OBSERVATION_FRAME_BYTES
  ) {
    throw new TypeError("Observation frame exceeds its resource limit.");
  }
  const frame = decode(decodeJsonFrame(event.data));
  if (frame.correlationId !== correlationId) {
    throw new TypeError("Observation correlation does not match.");
  }
  return frame;
};

export const acquireObservationSocket = (options: SocketOptions) =>
  Effect.acquireRelease(openObservationSocket(options), (socket) =>
    Effect.sync(() => {
      socket.close(1000, "client_closed");
    }),
  );
