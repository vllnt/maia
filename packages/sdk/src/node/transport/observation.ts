import {
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
  type NodeApiObservationSubscribe,
  nodeApiObservationSubscribeSchema,
  type SessionAttachFrame,
  type SessionAttachSubscribe,
  sessionAttachSubscribeSchema,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { MaiaClientError } from "../../request/index.js";
import { sessionAttachFrameReader } from "../../session-watch/effect.js";

import { observationCloseError, observationError } from "./close.js";
import type {
  NodeApiObservationOptions,
  SessionAttachOptions,
  WebSocketCloseEvent,
  WebSocketEvent,
  WebSocketLike,
} from "./options.js";
import {
  makeObservationQueue,
  type ObservationQueue,
  offerFrame,
} from "./queue.js";
import {
  acquireObservationSocket,
  authenticateSubscribe,
  decodeObservationFrame,
  type SocketOptions,
  type StreamContract,
  type StreamFrame,
} from "./socket.js";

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
