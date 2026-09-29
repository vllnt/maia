import {
  MAX_NODE_API_BODY_BYTES,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_AUTHORIZATION_HEADER,
  NODE_API_HTTP_METHOD,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_JSON_CONTENT_TYPE,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
  nodeApiAuthenticationSchema,
  type NodeApiConnectionDescriptor,
  type NodeApiEndpoint,
  nodeApiEndpointSchema,
  nodeApiHttpRequestSchema,
  type NodeApiHttpResponse,
  nodeApiHttpResponseSchema,
  type NodeApiInvocationAuthentication,
  nodeApiInvocationAuthenticationSchema,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
  type NodeApiObservationSubscribe,
  nodeApiObservationSubscribeSchema,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  createLocalNodeClient,
  type LocalNodeClient,
} from "../client/index.js";
import {
  MaiaClientError,
  type MaiaTransport,
  type TransportRequestOptions,
} from "../request/index.js";

const MAX_HTTP_IN_FLIGHT_REQUESTS = 8;
const MAX_OBSERVATION_BUFFERED_FRAMES = 256;
const REQUEST_DEADLINE_MS = 5000;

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

class NodeApiTransportError extends Error {
  public readonly _tag = "NodeApiTransportError";

  public constructor(
    public readonly reason:
      | "cancelled"
      | "deadline_exceeded"
      | "invalid_response"
      | "outcome_unknown"
      | "saturated"
      | "transport_failure",
    message: string,
  ) {
    super(message);
    this.name = "NodeApiTransportError";
  }
}

const transportError = (
  reason: NodeApiTransportError["reason"],
  message: string,
): NodeApiTransportError => new NodeApiTransportError(reason, message);

const CLIENT_ERROR_CODES = new Map<
  NodeApiTransportError["reason"],
  MaiaClientError["code"]
>([
  ["cancelled", "cancelled"],
  ["deadline_exceeded", "deadline_exceeded"],
  ["invalid_response", "invalid_response"],
  ["outcome_unknown", "outcome_unknown"],
  ["saturated", "saturated"],
  ["transport_failure", "transport_failure"],
]);

const toClientError = (
  error: unknown,
  signal?: AbortSignal,
): MaiaClientError => {
  if (error instanceof MaiaClientError) return error;
  if (signal?.aborted === true) {
    return new MaiaClientError(
      "cancelled",
      "The Maia Node API request was cancelled.",
      { cause: error },
    );
  }
  if (error instanceof NodeApiTransportError) {
    const code = CLIENT_ERROR_CODES.get(error.reason) ?? "transport_failure";
    return new MaiaClientError(code, error.message, { cause: error });
  }
  return new MaiaClientError(
    "transport_failure",
    "The Maia Node API transport failed.",
    { cause: error },
  );
};

const parseOptions = (options: NodeApiTransportOptions) =>
  Effect.try({
    catch: () =>
      transportError(
        "transport_failure",
        "The Maia Node API transport options are invalid.",
      ),
    try: () => ({
      credential: options.credential,
      endpoint: nodeApiEndpointSchema.parse(options.endpoint),
      fetch: options.fetch ?? globalThis.fetch,
      ...(options.invocationAuthentication === undefined
        ? {}
        : {
            invocationAuthentication:
              nodeApiInvocationAuthenticationSchema.parse(
                options.invocationAuthentication,
              ),
          }),
    }),
  });

const validateCredential = (token: string) =>
  Effect.try({
    catch: () =>
      transportError(
        "transport_failure",
        "The Maia Node API credential is invalid.",
      ),
    try: () =>
      nodeApiAuthenticationSchema.parse({
        scheme: "maia.node.bearer/v1",
        token,
      }).token,
  });

const resolveCredential = (credential: NodeApiCredential) =>
  (typeof credential === "string"
    ? Effect.succeed(credential)
    : Effect.tryPromise({
        catch: () =>
          transportError(
            "transport_failure",
            "The Maia Node API credential is unavailable.",
          ),
        try: credential,
      })
  ).pipe(Effect.flatMap(validateCredential));

class BoundedResponseReader {
  private readonly bytes = new Uint8Array(MAX_NODE_API_BODY_BYTES);
  private offset = 0;

  constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
  ) {}

  async read(signal: AbortSignal): Promise<string> {
    const cancel = (): void => {
      void this.reader.cancel(signal.reason).catch(() => false);
    };
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    try {
      return await this.readNext();
    } finally {
      signal.removeEventListener("abort", cancel);
      this.reader.releaseLock();
    }
  }

  private async readNext(): Promise<string> {
    const next = await this.reader.read();
    if (next.done) return this.decode();
    if (this.offset + next.value.byteLength > this.bytes.byteLength) {
      await this.reader.cancel("response_too_large");
      throw new TypeError("Response body exceeds its resource limit.");
    }
    this.bytes.set(next.value, this.offset);
    this.offset += next.value.byteLength;
    return this.readNext();
  }

  private decode(): string {
    if (this.offset === 0) throw new TypeError("Response body is empty.");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      this.bytes.subarray(0, this.offset),
    );
  }
}

const hasOversizedContentLength = (response: Response): boolean => {
  const raw = response.headers.get("content-length");
  if (raw === null || !/^\d+$/u.test(raw)) return false;
  return Number(raw) > MAX_NODE_API_BODY_BYTES;
};

const readBoundedResponse = (response: Response) =>
  Effect.tryPromise({
    catch: () =>
      transportError(
        "invalid_response",
        "The Maia Node API response could not be read within its limits.",
      ),
    try: (signal) => {
      if (hasOversizedContentLength(response) || response.body === null) {
        throw new TypeError("Response body exceeds its resource limit.");
      }
      return new BoundedResponseReader(response.body.getReader()).read(signal);
    },
  });

const validateResponseMetadata = (
  response: Response,
): Effect.Effect<void, NodeApiTransportError> => {
  if (response.redirected || response.url === "") {
    return Effect.fail(
      transportError(
        "invalid_response",
        "The Maia Node API returned an invalid HTTP response.",
      ),
    );
  }
  const contentType = response.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim();
  return contentType === NODE_API_JSON_CONTENT_TYPE
    ? Effect.void
    : Effect.fail(
        transportError(
          "invalid_response",
          "The Maia Node API returned an unsupported response type.",
        ),
      );
};

const decodeResponseBody = (body: string) =>
  Effect.try({
    catch: () =>
      transportError(
        "invalid_response",
        "The Maia Node API response failed runtime validation.",
      ),
    try: (): NodeApiHttpResponse =>
      nodeApiHttpResponseSchema.parse(JSON.parse(body) as unknown),
  });

const decodeHttpResponse = Effect.fn("NodeApiTransport.decodeResponse")(
  function* (response: Response, requestUrl: string) {
    const decoded = yield* validateResponseMetadata(response).pipe(
      Effect.andThen(readBoundedResponse(response)),
      Effect.flatMap(decodeResponseBody),
      Effect.mapError(() => dispatchFailure(true)),
    );
    // Authentication can fail before Node reads a request identity. Preserve
    // that HTTP rejection without inventing correlation or an operation receipt.
    if (
      response.status === 401 &&
      response.url === requestUrl &&
      decoded.correlationId === undefined &&
      !decoded.payload.ok &&
      decoded.payload.error.code === "authentication_failed"
    ) {
      return yield* Effect.fail(
        new MaiaClientError(
          "remote_error",
          "The Maia Node API rejected authentication.",
          { remoteError: decoded.payload.error },
        ),
      );
    }
    return decoded;
  },
);

type DispatchState = { dispatched: boolean };

type HttpRequestContext = {
  readonly dispatchState: DispatchState;
  readonly envelope: ProtocolRequestEnvelope<unknown>;
  readonly options: NodeApiTransportOptions;
  readonly signal?: AbortSignal;
};

type ParsedOptions = Effect.Success<ReturnType<typeof parseOptions>>;

const encodeHttpBody = (envelope: ProtocolRequestEnvelope<unknown>) =>
  Effect.try({
    catch: () =>
      transportError(
        "transport_failure",
        "The Maia Node API request failed runtime validation.",
      ),
    try: () => JSON.stringify(nodeApiHttpRequestSchema.parse(envelope)),
  }).pipe(
    Effect.filterOrFail(
      (body) =>
        new TextEncoder().encode(body).byteLength <= MAX_NODE_API_BODY_BYTES,
      () =>
        transportError(
          "transport_failure",
          "The Maia Node API request exceeded its resource limit.",
        ),
    ),
  );

const requestHeaders = (options: ParsedOptions, token: string): Headers => {
  const headers = new Headers([
    ["content-type", NODE_API_JSON_CONTENT_TYPE],
    [NODE_API_AUTHORIZATION_HEADER, `Bearer ${token}`],
  ]);
  if (options.invocationAuthentication !== undefined) {
    headers.set(
      NODE_API_INVOCATION_CREDENTIAL_HEADER,
      options.invocationAuthentication.credential,
    );
  }
  return headers;
};

const dispatchFailure = (dispatched: boolean): NodeApiTransportError =>
  dispatched
    ? transportError(
        "outcome_unknown",
        "The Maia Node API request outcome is unknown.",
      )
    : transportError(
        "transport_failure",
        "The Maia Node API request could not be dispatched.",
      );

type DispatchInput = {
  readonly body: string;
  readonly context: HttpRequestContext;
  readonly options: ParsedOptions;
  readonly token: string;
};

const forwardAbort = (
  source: AbortSignal,
  target: AbortController,
): (() => void) => {
  const abort = (): void => {
    target.abort(source.reason);
  };
  if (source.aborted) abort();
  else source.addEventListener("abort", abort, { once: true });
  return () => {
    source.removeEventListener("abort", abort);
  };
};

const combinedRequestSignal = (
  effectSignal: AbortSignal,
  callerSignal?: AbortSignal,
): { readonly release: () => void; readonly signal: AbortSignal } => {
  const controller = new AbortController();
  const releases = [forwardAbort(effectSignal, controller)];
  if (callerSignal !== undefined) {
    releases.push(forwardAbort(callerSignal, controller));
  }
  return {
    release: () => {
      releases.forEach((release) => {
        release();
      });
    },
    signal: controller.signal,
  };
};

const dispatchHttpRequest = (input: DispatchInput) =>
  Effect.tryPromise({
    catch: () => dispatchFailure(input.context.dispatchState.dispatched),
    try: (effectSignal) => {
      const combined = combinedRequestSignal(
        effectSignal,
        input.context.signal,
      );
      input.context.dispatchState.dispatched = true;
      return input.options
        .fetch(`${input.options.endpoint.origin}${NODE_API_OPERATION_PATH}`, {
          body: input.body,
          cache: "no-store",
          credentials: "omit",
          headers: requestHeaders(input.options, input.token),
          method: NODE_API_HTTP_METHOD,
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: combined.signal,
        })
        .finally(combined.release);
    },
  });

const executeHttpRequest = Effect.fn("NodeApiTransport.request")(function* (
  context: HttpRequestContext,
) {
  const options = yield* parseOptions(context.options);
  if (typeof options.fetch !== "function") {
    return yield* Effect.fail(
      transportError(
        "transport_failure",
        "No Maia Node API HTTP implementation is available.",
      ),
    );
  }
  const [body, token] = yield* Effect.all([
    encodeHttpBody(context.envelope),
    resolveCredential(options.credential),
  ]);
  const response = yield* dispatchHttpRequest({
    body,
    context,
    options,
    token,
  });
  return yield* decodeHttpResponse(
    response,
    `${options.endpoint.origin}${NODE_API_OPERATION_PATH}`,
  );
});

const deadlineFailure = (state: DispatchState): NodeApiTransportError =>
  state.dispatched
    ? transportError(
        "outcome_unknown",
        "The Maia Node API request outcome is unknown.",
      )
    : transportError(
        "deadline_exceeded",
        "The Maia Node API request deadline expired before dispatch.",
      );

const admitHttpRequest = (
  concurrency: Semaphore.Semaphore,
  context: HttpRequestContext,
) =>
  concurrency
    .withPermitsIfAvailable(1)(
      executeHttpRequest(context).pipe(
        Effect.timeoutOrElse({
          duration: REQUEST_DEADLINE_MS,
          orElse: () => Effect.fail(deadlineFailure(context.dispatchState)),
        }),
      ),
    )
    .pipe(
      Effect.flatMap((admitted) =>
        Option.isSome(admitted)
          ? Effect.succeed(admitted.value)
          : Effect.fail(
              transportError(
                "saturated",
                "The Maia Node API transport reached its concurrency limit.",
              ),
            ),
      ),
    );

type RunHttpInput = {
  readonly concurrency: Semaphore.Semaphore;
  readonly envelope: ProtocolRequestEnvelope<unknown>;
  readonly options: NodeApiTransportOptions;
  readonly requestOptions?: TransportRequestOptions;
};

const runHttpRequest = (input: RunHttpInput): Promise<unknown> => {
  const signal = input.requestOptions?.signal;
  const effect = admitHttpRequest(input.concurrency, {
    dispatchState: { dispatched: false },
    envelope: input.envelope,
    options: input.options,
    ...(signal === undefined ? {} : { signal }),
  });
  return Effect.runPromise(
    effect,
    signal === undefined ? undefined : { signal },
  ).catch((error: unknown) => {
    throw toClientError(error, signal);
  });
};

export const createNodeApiTransport = (
  options: NodeApiTransportOptions,
): MaiaTransport => {
  const concurrency = Semaphore.makeUnsafe(MAX_HTTP_IN_FLIGHT_REQUESTS);
  return {
    request: (envelope, requestOptions) =>
      runHttpRequest({
        concurrency,
        envelope,
        options,
        ...(requestOptions === undefined ? {} : { requestOptions }),
      }),
  };
};

export const createNodeApiClient = (
  options: NodeApiTransportOptions,
): LocalNodeClient => createLocalNodeClient(createNodeApiTransport(options));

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
    JSON.parse(event.data) as unknown,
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
