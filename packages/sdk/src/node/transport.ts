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
  type SessionAttachFrame,
  type SessionAttachSubscribe,
  sessionAttachSubscribeSchema,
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
import { sessionAttachFrameReader } from "../session-watch/effect.js";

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
   * operations and no others and never carries an Invocation attachment;
   * `pairing` sends a one-time pairing code or a paired client's credential
   * as `Authorization: Maia-Pairing`, which also reaches a private-network
   * origin and never carries an Invocation attachment.
   */
  readonly authorizationScheme?: "bearer" | "pairing" | "session";
  readonly credential: NodeApiCredential;
  readonly endpoint: NodeApiEndpoint;
  readonly fetch?: Fetch;
  readonly invocationAuthentication?: NodeApiInvocationAuthentication;
  /**
   * `coordinator` marks an external coordinator's operator requests
   * (`maia mcp`): the Node admits the coordinator tool operations and refuses
   * the rest, so a coordinator never answers an approval or confirms a preview.
   */
  readonly principal?: "coordinator";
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

/** One `session.attach` subscription; the SDK adds the authentication. */
export type SessionAttachRequest = Omit<
  SessionAttachSubscribe,
  "authentication"
>;

export type SessionAttachOptions = Omit<
  NodeApiObservationOptions,
  "subscribe"
> & {
  readonly request: SessionAttachRequest;
};

type StreamFrame = {
  readonly correlationId: string;
  readonly terminal: boolean;
};

/** One subscription the observation socket serves, with its own frame contract. */
type StreamContract<TFrame extends StreamFrame> = {
  readonly decode: (value: unknown) => TFrame;
  readonly subscribe: (token: string) => { readonly messageId: string };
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
  `${endpoint.origin.replace(/^http(s?):/u, "ws$1:")}${NODE_API_OBSERVATION_PATH}`;

const observationError = (message: string, cause?: unknown): MaiaClientError =>
  new MaiaClientError("transport_failure", message, { cause });

/**
 * A close the Node sends to refuse the subscriber, as its protocol refusal:
 * it classifies as `denied`, and a client that reattaches on a lost
 * transport stops instead of retrying (D-449).
 */
const observationRefusal = (
  code: "authentication_failed" | "authorization_failed",
  message: string,
): MaiaClientError =>
  new MaiaClientError("remote_error", message, {
    remoteError: { code, message, retryable: false },
    synthetic: true,
  });

/** The error of each close code the Node sends on purpose. */
const CLOSE_ERRORS = new Map<number, () => MaiaClientError>([
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
    () =>
      observationRefusal(
        "authentication_failed",
        "The Maia Node API observation authentication failed.",
      ),
  ],
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
    () =>
      new MaiaClientError(
        "invalid_response",
        "The Maia Node API observation requires a fresh snapshot.",
      ),
  ],
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
    () =>
      observationRefusal(
        "authorization_failed",
        "The Maia Node API observation policy was revoked.",
      ),
  ],
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.saturated,
    () =>
      new MaiaClientError(
        "saturated",
        "The Maia Node API observation consumer was saturated.",
      ),
  ],
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown,
    () => observationError("The Maia Node API observation server stopped."),
  ],
]);

const observationCloseError = (close: WebSocketCloseEvent): MaiaClientError =>
  CLOSE_ERRORS.get(close.code ?? 0)?.() ??
  observationError(
    "The Maia Node API observation connection closed unexpectedly.",
    close,
  );

type ObservationQueue<TFrame> = Queue.Queue<
  TFrame,
  Cause.Done | MaiaClientError
>;

const failSaturatedQueue = <TFrame>(
  queue: ObservationQueue<TFrame>,
  socket: WebSocketLike,
) =>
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

type OfferedFrame<TFrame extends StreamFrame> = {
  readonly frame: TFrame;
  readonly queue: ObservationQueue<TFrame>;
  readonly socket: WebSocketLike;
};

const handleOfferedFrame = <TFrame extends StreamFrame>(
  accepted: boolean,
  offered: OfferedFrame<TFrame>,
) => {
  if (!accepted) return failSaturatedQueue(offered.queue, offered.socket);
  return offered.frame.terminal ? Queue.end(offered.queue) : Effect.void;
};

const offerFrame = <TFrame extends StreamFrame>(
  queue: ObservationQueue<TFrame>,
  frame: TFrame,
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

type SocketOptions = Omit<NodeApiObservationOptions, "subscribe">;

const parseObservationEndpoint = (options: SocketOptions) =>
  Effect.try({
    catch: (error) =>
      observationError(
        "The Maia Node API observation endpoint is invalid.",
        error,
      ),
    try: () => nodeApiEndpointSchema.parse(options.endpoint),
  });

const authenticateSubscribe = Effect.fn("NodeApiObservation.authenticate")(
  function* <TFrame extends StreamFrame>(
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
  },
);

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

const decodeObservationFrame = <TFrame extends StreamFrame>(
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

type ObservationBridgeInput<TFrame extends StreamFrame> = {
  readonly decode: (value: unknown) => TFrame;
  readonly queue: ObservationQueue<TFrame>;
  readonly signal?: AbortSignal;
  readonly socket: WebSocketLike;
  readonly subscribe: { readonly messageId: string };
};

class ObservationSocketBridge<TFrame extends StreamFrame> {
  private closingWithFailure = false;
  private readonly decode: (value: unknown) => TFrame;
  private readonly queue: ObservationQueue<TFrame>;
  private readonly signal?: AbortSignal;
  private readonly socket: WebSocketLike;
  private readonly subscribe: { readonly messageId: string };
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
        this.decode,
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

  constructor(input: ObservationBridgeInput<TFrame>) {
    this.decode = input.decode;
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

const makeObservationQueue = <TFrame>() =>
  Queue.make<TFrame, Cause.Done | MaiaClientError>({
    capacity: MAX_OBSERVATION_BUFFERED_FRAMES,
    strategy: "dropping",
  });

const acquireObservationSocket = (options: SocketOptions) =>
  Effect.acquireRelease(openObservationSocket(options), (socket) =>
    Effect.sync(() => {
      socket.close(1000, "client_closed");
    }),
  );

const installObservationBridge = <TFrame extends StreamFrame>(
  bridge: ObservationSocketBridge<TFrame>,
) =>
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
  function* <TFrame extends StreamFrame>(
    options: SocketOptions,
    contract: StreamContract<TFrame>,
  ) {
    yield* ensureObservationActive(options.signal);
    const [subscribe, queue, socket] = yield* Effect.all([
      authenticateSubscribe(options, contract),
      makeObservationQueue<TFrame>(),
      acquireObservationSocket(options),
    ]);
    const bridge = new ObservationSocketBridge<TFrame>({
      decode: contract.decode,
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
  Stream.unwrap(
    buildObservationStream(options, {
      decode: (value) => nodeApiObservationFrameSchema.parse(value),
      subscribe: (token): NodeApiObservationSubscribe =>
        nodeApiObservationSubscribeSchema.parse({
          ...options.subscribe,
          authentication: { scheme: "maia.node.bearer/v1", token },
        }),
    }),
  );

export const subscribeNodeApiObservations = (
  options: NodeApiObservationOptions,
): AsyncIterable<NodeApiObservationFrame> =>
  Stream.toAsyncIterable(makeObservationStream(options));

/**
 * The frames of one Session attachment, in order: `attached`, the replay or
 * snapshot records, `synchronized`, then live records and heartbeats until a
 * terminal `resync` or `error`.
 */
export const makeSessionAttachStream = (
  options: SessionAttachOptions,
): Stream.Stream<SessionAttachFrame, MaiaClientError> =>
  Stream.unwrap(
    buildObservationStream(options, {
      decode: (value) => sessionAttachFrameReader.parse(value),
      subscribe: (token): SessionAttachSubscribe =>
        sessionAttachSubscribeSchema.parse({
          ...options.request,
          authentication: { scheme: "maia.node.bearer/v1", token },
        }),
    }),
  );

/** Attaches to one Session's item stream; an aborted signal closes the socket. */
export const attachSession = (
  options: SessionAttachOptions,
): AsyncIterable<SessionAttachFrame> =>
  Stream.toAsyncIterable(makeSessionAttachStream(options));
