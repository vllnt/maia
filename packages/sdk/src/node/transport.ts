import {
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_OBSERVATION_PATH,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
  type NodeApiConnectionDescriptor,
  type NodeApiEndpoint,
  nodeApiEndpointSchema,
  type NodeApiInvocationAuthentication,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
  type NodeApiObservationSubscribe,
  nodeApiObservationSubscribeSchema,
} from "@maiaos/protocol";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  createLocalNodeClient,
  type LocalNodeClient,
} from "../client/index.js";
import { MaiaClientError, type MaiaTransport } from "../request/index.js";

import {
  makeNodeApiHttpRequest,
  resolveCredential,
  toClientError,
} from "./http.js";

const MAX_OBSERVATION_BUFFERED_FRAMES = 256;

type Fetch = typeof globalThis.fetch;

type WebSocketEvent = { readonly data?: unknown };
type WebSocketCloseEvent = { readonly code?: number; readonly reason?: string };
type WebSocketLike = {
  readonly addEventListener: (
    type: "close" | "error" | "message" | "open",
    listener: (event: WebSocketCloseEvent | WebSocketEvent) => void,
  ) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly readyState?: number;
  readonly removeEventListener: (
    type: "close" | "error" | "message" | "open",
    listener: (event: WebSocketCloseEvent | WebSocketEvent) => void,
  ) => void;
  readonly send: (data: string) => void;
};
type WebSocketFactory = (
  url: string,
  protocols: readonly string[],
) => WebSocketLike;

export type NodeApiCredential = (() => Promise<string>) | string;

export type NodeApiTransportOptions = {
  /**
   * `bearer` (the default) sends the operator's profile credential;
   * `session` sends an executor Session's own credential as
   * `Authorization: Maia-Session`, which reaches that Session's role
   * operations and no others and never carries an Invocation attachment.
   */
  readonly authorizationScheme?: "bearer" | "session";
  readonly credential: NodeApiCredential;
  readonly endpoint: NodeApiEndpoint;
  readonly fetch?: Fetch;
  readonly invocationAuthentication?: NodeApiInvocationAuthentication;
};

export type NodeApiConnection = {
  readonly client: LocalNodeClient;
  readonly descriptor: NodeApiConnectionDescriptor;
};

export type NodeApiObservationRequest = Omit<
  NodeApiObservationSubscribe,
  "authentication"
>;

export type NodeApiObservationOptions = {
  readonly credential: NodeApiCredential;
  readonly endpoint: NodeApiEndpoint;
  readonly signal?: AbortSignal;
  readonly subscribe: NodeApiObservationRequest;
  readonly webSocketFactory?: WebSocketFactory;
};

/** The Promise facade of the Effect HTTP transport; an aborted signal interrupts the request. */
export const createNodeApiTransport = (
  options: NodeApiTransportOptions,
): MaiaTransport => {
  const request = makeNodeApiHttpRequest(options);
  return {
    request: (envelope, requestOptions) => {
      const signal = requestOptions?.signal;
      return Effect.runPromise(
        request(envelope, requestOptions),
        signal === undefined ? undefined : { signal },
      ).catch((error: unknown) => {
        throw toClientError(error, signal);
      });
    },
  };
};

export const createNodeApiClient = (
  options: NodeApiTransportOptions,
): LocalNodeClient => createLocalNodeClient(createNodeApiTransport(options));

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
  `${endpoint.origin.replace(/^http:/u, "ws:")}${NODE_API_OBSERVATION_PATH}`;

const observationError = (message: string, cause?: unknown): MaiaClientError =>
  new MaiaClientError("transport_failure", message, { cause });

const observationCloseError = (close: WebSocketCloseEvent): MaiaClientError => {
  if (close.code === NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed) {
    return observationError(
      "The Maia Node API observation authentication failed.",
    );
  }
  if (close.code === NODE_API_WEBSOCKET_CLOSE_CODES.saturated) {
    return new MaiaClientError(
      "saturated",
      "The Maia Node API observation consumer was saturated.",
    );
  }
  if (close.code === NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown) {
    return observationError("The Maia Node API observation server stopped.");
  }
  if (
    close.code === NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired ||
    close.code === NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked
  ) {
    return new MaiaClientError(
      "invalid_response",
      "The Maia Node API observation requires a fresh snapshot.",
    );
  }
  return observationError(
    "The Maia Node API observation connection closed unexpectedly.",
    close,
  );
};

type ObservationQueue = Queue.Queue<
  NodeApiObservationFrame,
  Cause.Done | MaiaClientError
>;

const failSaturatedQueue = (queue: ObservationQueue, socket: WebSocketLike) =>
  Queue.fail(
    queue,
    observationError("The Maia Node API observation buffer is saturated."),
  ).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        socket.close(4429);
      }),
    ),
  );

type OfferedFrame = {
  readonly frame: NodeApiObservationFrame;
  readonly queue: ObservationQueue;
  readonly socket: WebSocketLike;
};

const handleOfferedFrame = (accepted: boolean, offered: OfferedFrame) => {
  if (!accepted) return failSaturatedQueue(offered.queue, offered.socket);
  return offered.frame.terminal ? Queue.end(offered.queue) : Effect.void;
};

const offerFrame = (
  queue: ObservationQueue,
  frame: NodeApiObservationFrame,
  socket: WebSocketLike,
): void => {
  Effect.runFork(
    Queue.offer(queue, frame).pipe(
      Effect.flatMap((accepted) =>
        handleOfferedFrame(accepted, { frame, queue, socket }),
      ),
    ),
  );
};

const parseObservationEndpoint = (options: NodeApiObservationOptions) =>
  Effect.try({
    catch: (error) =>
      observationError(
        "The Maia Node API observation endpoint is invalid.",
        error,
      ),
    try: () => nodeApiEndpointSchema.parse(options.endpoint),
  });

const authenticateSubscribe = Effect.fn("NodeApiObservation.authenticate")(
  function* (options: NodeApiObservationOptions) {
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
      try: () =>
        nodeApiObservationSubscribeSchema.parse({
          ...options.subscribe,
          authentication: { scheme: "maia.node.bearer/v1", token },
        }),
    });
  },
);

const openObservationSocket = Effect.fn("NodeApiObservation.open")(function* (
  options: NodeApiObservationOptions,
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

const decodeObservationFrame = (
  event: WebSocketEvent,
  correlationId: string,
): NodeApiObservationFrame => {
  if (typeof event.data !== "string") {
    throw new TypeError("Observation frames must be text.");
  }
  if (
    new TextEncoder().encode(event.data).byteLength >
    MAX_NODE_API_OBSERVATION_FRAME_BYTES
  ) {
    throw new TypeError("Observation frame exceeds its resource limit.");
  }
  const frame = nodeApiObservationFrameSchema.parse(
    decodeJsonFrame(event.data),
  );
  if (frame.correlationId !== correlationId) {
    throw new TypeError("Observation correlation does not match.");
  }
  return frame;
};

type ObservationBridgeInput = {
  readonly queue: ObservationQueue;
  readonly signal?: AbortSignal;
  readonly socket: WebSocketLike;
  readonly subscribe: NodeApiObservationSubscribe;
};

class ObservationSocketBridge {
  private closingWithFailure = false;
  private readonly queue: ObservationQueue;
  private readonly signal?: AbortSignal;
  private readonly socket: WebSocketLike;
  private readonly subscribe: NodeApiObservationSubscribe;
  private terminalReceived = false;
  readonly onAbort = (): void => {
    this.closingWithFailure = true;
    Effect.runFork(
      Queue.fail(
        this.queue,
        new MaiaClientError(
          "cancelled",
          "The Maia Node API observation was cancelled.",
        ),
      ),
    );
    this.socket.close(1000, "client_closed");
  };

  readonly onClose = (event: WebSocketCloseEvent | WebSocketEvent): void => {
    const close = event as WebSocketCloseEvent;
    if (this.terminalReceived || close.code === 1000) {
      if (!this.closingWithFailure) Effect.runFork(Queue.end(this.queue));
      return;
    }
    this.closingWithFailure = true;
    Effect.runFork(Queue.fail(this.queue, observationCloseError(close)));
  };

  readonly onError = (event: WebSocketCloseEvent | WebSocketEvent): void => {
    this.closingWithFailure = true;
    Effect.runFork(
      Queue.fail(
        this.queue,
        observationError(
          "The Maia Node API observation transport failed.",
          event,
        ),
      ),
    );
  };

  readonly onMessage = (event: WebSocketCloseEvent | WebSocketEvent): void => {
    try {
      const frame = decodeObservationFrame(
        event as WebSocketEvent,
        this.subscribe.messageId,
      );
      this.terminalReceived = frame.terminal;
      offerFrame(this.queue, frame, this.socket);
    } catch (error) {
      this.failInvalidFrame(error);
    }
  };

  readonly onOpen = (): void => {
    this.socket.send(JSON.stringify(this.subscribe));
  };

  constructor(input: ObservationBridgeInput) {
    this.queue = input.queue;
    this.signal = input.signal;
    this.socket = input.socket;
    this.subscribe = input.subscribe;
  }

  install(): void {
    this.socket.addEventListener("close", this.onClose);
    this.socket.addEventListener("error", this.onError);
    this.socket.addEventListener("message", this.onMessage);
    this.socket.addEventListener("open", this.onOpen);
    this.signal?.addEventListener("abort", this.onAbort, { once: true });
    if (this.signal?.aborted === true) this.onAbort();
    else if (this.socket.readyState === 1) this.onOpen();
  }

  uninstall(): void {
    this.socket.removeEventListener("close", this.onClose);
    this.socket.removeEventListener("error", this.onError);
    this.socket.removeEventListener("message", this.onMessage);
    this.socket.removeEventListener("open", this.onOpen);
    this.signal?.removeEventListener("abort", this.onAbort);
  }

  private failInvalidFrame(error: unknown): void {
    this.closingWithFailure = true;
    Effect.runFork(
      Queue.fail(
        this.queue,
        observationError(
          "The Maia Node API observation frame is invalid.",
          error,
        ),
      ).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            this.socket.close(4400);
          }),
        ),
      ),
    );
  }
}

const makeObservationQueue = () =>
  Queue.make<NodeApiObservationFrame, Cause.Done | MaiaClientError>({
    capacity: MAX_OBSERVATION_BUFFERED_FRAMES,
    strategy: "dropping",
  });

const acquireObservationSocket = (options: NodeApiObservationOptions) =>
  Effect.acquireRelease(openObservationSocket(options), (socket) =>
    Effect.sync(() => {
      socket.close(1000, "client_closed");
    }),
  );

const installObservationBridge = (bridge: ObservationSocketBridge) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      bridge.install();
    }),
    () =>
      Effect.sync(() => {
        bridge.uninstall();
      }),
  );

const ensureObservationActive = (signal?: AbortSignal) =>
  signal?.aborted === true
    ? Effect.fail(
        new MaiaClientError(
          "cancelled",
          "The Maia Node API observation was cancelled.",
        ),
      )
    : Effect.void;

const buildObservationStream = Effect.fn("NodeApiObservation.stream")(
  function* (options: NodeApiObservationOptions) {
    yield* ensureObservationActive(options.signal);
    const [subscribe, queue, socket] = yield* Effect.all([
      authenticateSubscribe(options),
      makeObservationQueue(),
      acquireObservationSocket(options),
    ]);
    const bridge = new ObservationSocketBridge({
      queue,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      socket,
      subscribe,
    });
    yield* installObservationBridge(bridge);
    return Stream.fromQueue(queue);
  },
);

const makeObservationStream = (
  options: NodeApiObservationOptions,
): Stream.Stream<NodeApiObservationFrame, MaiaClientError> =>
  Stream.unwrap(buildObservationStream(options));

export const subscribeNodeApiObservations = (
  options: NodeApiObservationOptions,
): AsyncIterable<NodeApiObservationFrame> =>
  Stream.toAsyncIterable(makeObservationStream(options));
