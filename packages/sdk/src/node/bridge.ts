import { Buffer } from "node:buffer";

import {
  type BridgeClientFrame,
  bridgeClientFrameSchema,
  type BridgeRequestFrame,
  type BridgeServerFrame,
  localNodeOperationErrorCodeSchema,
  type LocalNodeStatusResult,
  localNodeStatusResultSchema,
  MAIA_PROTOCOL_VERSION,
  MAX_BRIDGE_FRAME_BYTES,
  MAX_BRIDGE_IN_FLIGHT,
  MAX_BRIDGE_STREAMS,
  NODE_API_SCHEMA_VERSION,
  type ProtocolRequestEnvelope,
  type SessionAttachFrame,
} from "@maiaos/protocol";
import type * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import {
  type LocalNodeEffectClient,
  makeLocalNodeEffectClient,
} from "../client/effect.js";
import { makeLocalNodeEffectRequester } from "../request/effect.js";
import {
  MaiaClientError,
  type MaiaClientErrorCode,
  type MaiaTransport,
} from "../request/index.js";
import { sessionAttachFrameReader } from "../session-watch/effect.js";

import {
  decodeServerFrame,
  encodeFrame,
  failureRemoteError,
  type FrameLine,
  splitFrameLines,
} from "./bridge-frame.js";
import { bridgeDeadlineMs } from "./deadlines.js";
import type { SessionAttachRequest } from "./transport.js";

const DEFAULT_HELLO_DEADLINE = Duration.seconds(20);
/** Frames one stream holds for a reader; a reader further behind loses the stream, not the bridge. */
const MAX_STREAM_BUFFERED_FRAMES = 256;

export class BridgeError extends Data.TaggedError("BridgeError")<{
  readonly message: string;
  readonly reason:
    "closed" | "deadline_exceeded" | "node_unavailable" | "protocol_invalid";
}> {}

export type BridgeHello = {
  readonly status: LocalNodeStatusResult;
  /** The maia-node version that serves the bridge on the host. */
  readonly version: string;
};

export type NodeBridge = {
  /**
   * One Session's frames over this bridge, from `after` when given: the Node's
   * replay or snapshot, then live frames. Ending the stream unsubscribes;
   * a lost bridge or socket fails it with a transport failure, and the caller
   * resubscribes after its cursor.
   */
  readonly attachSession: (
    parameters: SessionAttachRequest["parameters"],
    options: { readonly messageId: string },
  ) => Stream.Stream<SessionAttachFrame, MaiaClientError>;
  /** The Node's operations as Effect values, over this bridge. */
  readonly client: LocalNodeEffectClient;
  /** True once the bridge's output ended: every later request fails. */
  readonly closed: Effect.Effect<boolean>;
  /**
   * The same operations as an external coordinator's (`maia mcp`): each
   * request carries the coordinator mark, so the Node admits the coordinator
   * tool operations alone, as on loopback.
   */
  readonly coordinator: LocalNodeEffectClient;
  /** `attachSession` as the coordinator's: the subscribe carries the coordinator mark. */
  readonly coordinatorAttachSession: NodeBridge["attachSession"];
  readonly hello: BridgeHello;
  /** The Promise transport: `createLocalNodeClient(bridge.transport)`. */
  readonly transport: MaiaTransport;
};

const BASE_CLIENT_CODES = new Set<string>([
  "cancelled",
  "correlation_mismatch",
  "invalid_request",
  "invalid_response",
  "remote_error",
  "transport_failure",
]);

const isClientCode = (code: string): code is MaiaClientErrorCode =>
  BASE_CLIENT_CODES.has(code) ||
  localNodeOperationErrorCodeSchema.safeParse(code).success;

const clientError = (
  frame: Extract<BridgeServerFrame, { type: "failure" }>,
): MaiaClientError => {
  const remote = failureRemoteError(frame);
  return new MaiaClientError(
    isClientCode(frame.code) ? frame.code : "transport_failure",
    frame.message,
    remote === undefined ? undefined : { remoteError: remote },
  );
};

const outcomeUnknown = (): MaiaClientError =>
  new MaiaClientError(
    "outcome_unknown",
    "The bridged request outcome is unknown.",
  );

type StreamQueue = Queue.Queue<
  SessionAttachFrame,
  Cause.Done | MaiaClientError
>;

type State = {
  /** Streams their reader stopped; each keeps its ID and slot until its `end` arrives. */
  readonly cancelled: Set<string>;
  closed: boolean;
  readonly hello: Deferred.Deferred<BridgeHello, BridgeError>;
  readonly outgoing: Queue.Queue<string, Cause.Done>;
  readonly pending: Map<string, Deferred.Deferred<unknown, MaiaClientError>>;
  /** The streams the bridge has not answered yet: no item or end came for them. */
  readonly silent: Set<string>;
  /** The open streams by message ID; the bridge's `end` frame removes one. */
  readonly streams: Map<string, StreamQueue>;
};

const protocolInvalid = (message: string) =>
  new BridgeError({ message, reason: "protocol_invalid" });

/** Maia's words for why a bridge has no Node; the frame's own `message` is the host's text and reaches no caller. */
const unavailableMessage = (
  reason: Extract<BridgeServerFrame, { type: "unavailable" }>["reason"],
): string => {
  switch (reason) {
    case "credential_unavailable":
      return "The bridge could not read the Node's local credential.";
    case "node_unavailable":
      return "No ready Maia Node answers behind the bridge.";
  }
};

const acceptHello = (state: State, frame: BridgeServerFrame) => {
  if (frame.type === "unavailable") {
    return Deferred.fail(
      state.hello,
      new BridgeError({
        message: unavailableMessage(frame.reason),
        reason: "node_unavailable",
      }),
    );
  }
  const status =
    frame.type === "ready"
      ? localNodeStatusResultSchema.safeParse(frame.status)
      : undefined;
  return status?.success === true && frame.type === "ready"
    ? Deferred.succeed(state.hello, {
        status: status.data,
        version: frame.version,
      })
    : Deferred.fail(
        state.hello,
        protocolInvalid("The bridge greeted without a valid node.status."),
      );
};

/** `maia-node bridge` exits with this on a frame it does not know: its protocol exit code. */
const BRIDGE_EXIT_PROTOCOL = 65;

/**
 * A bridge built before streams refuses a `subscribe` as an invalid frame and
 * exits 65, so a stream it never answered that ends this way cannot stream
 * and the caller must not retry it.
 */
const streamsUnsupported = (): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The bridge does not carry Session streams.",
    {
      remoteError: {
        code: "command_not_implemented",
        message:
          "Attaching to a Session on this Node is not implemented: its SSH bridge predates streams. Update the Node, or follow the Session with 'maia session turn wait' and 'maia session turn show --include-content'.",
        retryable: false,
      },
      synthetic: true,
    },
  );

const closedUnderStream = (): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The Maia Node bridge closed under the Session stream.",
  );

/** A stream the bridge refused or the Node failed: final, so the code stays and the caller does not retry. */
const refusedStream = (code: string): MaiaClientError => {
  if (code === "stream_unsupported") return streamsUnsupported();
  const message = "The bridge could not serve the Session stream.";
  return new MaiaClientError(
    isClientCode(code) ? code : "remote_error",
    message,
    {
      remoteError: { code, message, retryable: false },
      synthetic: true,
    },
  );
};

const streamLost = (): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The Session stream was lost; reattach after its cursor.",
  );

/** One Node frame to its stream; a reader past the buffer loses the stream, never blocks the bridge. */
const deliver = (
  state: State,
  frame: Extract<BridgeServerFrame, { type: "item" }>,
) => {
  const queue = state.streams.get(frame.messageId);
  if (queue === undefined || state.cancelled.has(frame.messageId))
    return Effect.void;
  state.silent.delete(frame.messageId);
  const parsed = sessionAttachFrameReader.safeParse(frame.frame);
  if (!parsed.success)
    return Queue.fail(
      queue,
      new MaiaClientError(
        "invalid_response",
        "The bridge sent a Session frame that failed validation.",
      ),
    );
  return Queue.offer(queue, parsed.data).pipe(
    Effect.flatMap((accepted) =>
      accepted ? Effect.void : Queue.fail(queue, streamLost()),
    ),
  );
};

/** The bridge ended a stream: how it ends for the reader depends on why. */
export const endStream = (
  state: State,
  frame: Extract<BridgeServerFrame, { type: "end" }>,
) => {
  const queue = state.streams.get(frame.messageId);
  if (queue === undefined) return Effect.void;
  state.streams.delete(frame.messageId);
  state.silent.delete(frame.messageId);
  if (state.cancelled.delete(frame.messageId)) return Effect.void;
  if (frame.reason === "lost") return Queue.fail(queue, streamLost());
  return frame.reason === "failure"
    ? Queue.fail(queue, refusedStream(frame.code))
    : Queue.end(queue);
};

const settle = (state: State, frame: BridgeServerFrame) => {
  if (frame.type === "item") return deliver(state, frame);
  if (frame.type === "end") return endStream(state, frame);
  if (frame.type === "response") {
    const deferred = state.pending.get(String(frame.envelope.correlationId));
    return deferred === undefined
      ? Effect.void
      : Deferred.succeed(deferred, frame.envelope);
  }
  if (frame.type === "failure") {
    const deferred = state.pending.get(frame.messageId);
    return deferred === undefined
      ? Effect.void
      : Deferred.fail(deferred, clientError(frame));
  }
  return Effect.fail(protocolInvalid("The bridge greeted twice."));
};

const onLine = (state: State) => (line: FrameLine) => {
  const frame = line._tag === "Line" ? decodeServerFrame(line.text) : undefined;
  if (frame === undefined) {
    // Before the greeting, this is why the bridge never greeted.
    const invalid = protocolInvalid("The bridge sent an invalid frame.");
    return Deferred.fail(state.hello, invalid).pipe(
      Effect.andThen(Effect.fail(invalid)),
    );
  }
  return Deferred.isDone(state.hello).pipe(
    Effect.flatMap((greeted) =>
      greeted ? settle(state, frame) : acceptHello(state, frame),
    ),
  );
};

/** The bridge's exit code once its output ended, or -1 when it stays up. */
const exitOf = (handle: ChildProcessHandle) =>
  handle.exitCode.pipe(
    Effect.map(Number),
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => -1),
  );

/** Fails every waiting caller once the bridge's output ends. */
const close = (state: State, exitCode: number) =>
  Effect.suspend(() => {
    state.closed = true;
    const waiting = [...state.pending.values()];
    const streaming = [...state.streams.entries()];
    const unsupported = exitCode === BRIDGE_EXIT_PROTOCOL;
    state.pending.clear();
    state.streams.clear();
    return Effect.all(
      [
        ...streaming.map(([messageId, queue]) =>
          Queue.fail(
            queue,
            unsupported && state.silent.has(messageId)
              ? streamsUnsupported()
              : closedUnderStream(),
          ),
        ),
        Deferred.fail(
          state.hello,
          new BridgeError({
            message: "The bridge closed before it greeted.",
            reason: "closed",
          }),
        ),
        ...waiting.map((deferred) => Deferred.fail(deferred, outcomeUnknown())),
      ],
      { discard: true },
    );
  });

const readFrames = (state: State, handle: ChildProcessHandle) =>
  handle.stdout.pipe(
    splitFrameLines(MAX_BRIDGE_FRAME_BYTES),
    Stream.runForEach((lines) =>
      Effect.forEach(lines, onLine(state), { discard: true }),
    ),
    Effect.ignore,
    Effect.ensuring(
      Effect.suspend(() =>
        state.silent.size > 0 ? exitOf(handle) : Effect.succeed(-1),
      ).pipe(Effect.flatMap((exitCode) => close(state, exitCode))),
    ),
  );

const admissionFailure = (
  state: State,
  messageId: string,
): MaiaClientError | undefined => {
  if (state.closed) {
    return new MaiaClientError(
      "transport_failure",
      "The Maia Node bridge is closed.",
    );
  }
  if (state.pending.has(messageId)) {
    return new MaiaClientError(
      "invalid_request",
      "A bridged request with this message ID is already in flight.",
    );
  }
  return state.pending.size >= MAX_BRIDGE_IN_FLIGHT
    ? new MaiaClientError(
        "saturated",
        "The Maia Node bridge reached its concurrency limit.",
      )
    : undefined;
};

/**
 * The frame as a line, checked as the bridge checks it: the same schema and
 * line limit. A frame the bridge would refuse makes it exit, so it never leaves.
 */
const outgoingLine = (frame: BridgeClientFrame): MaiaClientError | string => {
  const line = encodeFrame(frame);
  return bridgeClientFrameSchema.safeParse(frame).success &&
    Buffer.byteLength(line) - 1 <= MAX_BRIDGE_FRAME_BYTES
    ? line
    : new MaiaClientError(
        "invalid_request",
        "The bridged frame is invalid or too large, so it was not sent.",
      );
};

const notSent = (): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The Maia Node bridge closed before the request was sent.",
  );

/**
 * A request the closed output queue refused never left this process, so it
 * fails as a transport failure; once sent, a lost answer is `outcome_unknown`.
 */
const dispatch = (
  state: State,
  envelope: ProtocolRequestEnvelope<unknown>,
  principal: BridgeRequestFrame["principal"],
): Effect.Effect<unknown, MaiaClientError> =>
  Effect.gen(function* () {
    const line = outgoingLine({
      envelope: { ...envelope },
      ...(principal === undefined ? {} : { principal }),
      type: "request",
    });
    if (line instanceof MaiaClientError) return yield* Effect.fail(line);
    const deferred = yield* Deferred.make<unknown, MaiaClientError>();
    state.pending.set(envelope.messageId, deferred);
    const sent = yield* Queue.offer(state.outgoing, line);
    return sent
      ? yield* Deferred.await(deferred)
      : yield* Effect.fail(notSent());
  }).pipe(
    Effect.timeoutOrElse({
      duration: bridgeDeadlineMs(envelope),
      orElse: () => Effect.fail(outcomeUnknown()),
    }),
    Effect.ensuring(
      Effect.sync(() => state.pending.delete(envelope.messageId)),
    ),
  );

const request = (
  state: State,
  envelope: ProtocolRequestEnvelope<unknown>,
  principal?: BridgeRequestFrame["principal"],
): Effect.Effect<unknown, MaiaClientError> =>
  Effect.suspend(() => {
    const refused = admissionFailure(state, envelope.messageId);
    return refused === undefined
      ? dispatch(state, envelope, principal)
      : Effect.fail(refused);
  });

const clientOver = (
  state: State,
  principal?: BridgeRequestFrame["principal"],
): LocalNodeEffectClient =>
  makeLocalNodeEffectClient(
    makeLocalNodeEffectRequester({
      request: (envelope) => request(state, envelope, principal),
    }),
  );

const subscribeLine = (
  messageId: string,
  parameters: SessionAttachRequest["parameters"],
  principal: BridgeRequestFrame["principal"],
): MaiaClientError | string =>
  outgoingLine({
    envelope: {
      kind: "subscribe",
      messageId,
      operationId: "session.attach",
      parameters,
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
    },
    ...(principal === undefined ? {} : { principal }),
    type: "subscribe",
  });

const streamRefusal = (
  state: State,
  messageId: string,
): MaiaClientError | undefined => {
  if (state.closed)
    return new MaiaClientError(
      "transport_failure",
      "The Maia Node bridge is closed.",
    );
  if (state.streams.has(messageId))
    return new MaiaClientError(
      "invalid_request",
      "A Session stream with this message ID is already open.",
    );
  return state.streams.size >= MAX_BRIDGE_STREAMS
    ? new MaiaClientError(
        "saturated",
        "The Maia Node bridge reached its stream limit.",
      )
    : undefined;
};

/**
 * Checks admission, queues the `subscribe` and takes the stream's slot in one
 * step that never yields: a stop lands before it (nothing sent) or after it
 * (an `end` is due), and a close or a twin with the same ID never lands inside
 * it. A full output queue means a stalled bridge.
 */
const register = (
  state: State,
  { line, messageId }: { readonly line: string; readonly messageId: string },
  queue: StreamQueue,
) =>
  Effect.suspend(() => {
    const refused = streamRefusal(state, messageId);
    if (refused !== undefined) return Effect.fail(refused);
    if (!Queue.offerUnsafe(state.outgoing, line))
      return Effect.fail(
        state.closed
          ? notSent()
          : new MaiaClientError(
              "saturated",
              "The Maia Node bridge is not taking frames.",
            ),
      );
    state.streams.set(messageId, queue);
    state.silent.add(messageId);
    return Effect.succeed(queue);
  });

/**
 * Stopping the reader unsubscribes, unless the bridge already ended the
 * stream or a newer stream holds the ID. The ID and the slot stay taken until
 * the bridge's `end` arrives, so a reused ID never meets the old stream's
 * frames and a stalled bridge cannot pile up cleanups past the stream cap.
 */
const unsubscribed = (state: State, messageId: string, queue: StreamQueue) =>
  Effect.suspend(() => {
    if (state.streams.get(messageId) !== queue) return Effect.void;
    state.silent.delete(messageId);
    state.cancelled.add(messageId);
    return Queue.offer(
      state.outgoing,
      encodeFrame({ messageId, type: "unsubscribe" }),
    ).pipe(Effect.asVoid, Effect.forkDetach, Effect.asVoid);
  });

export const attachSessionOver =
  (
    state: State,
    principal?: BridgeRequestFrame["principal"],
  ): NodeBridge["attachSession"] =>
  (parameters, { messageId }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const line = subscribeLine(messageId, parameters, principal);
        if (line instanceof MaiaClientError) return yield* Effect.fail(line);
        const buffer = yield* Queue.make<
          SessionAttachFrame,
          Cause.Done | MaiaClientError
        >({ capacity: MAX_STREAM_BUFFERED_FRAMES, strategy: "dropping" });
        const queue = yield* Effect.acquireRelease(
          register(state, { line, messageId }, buffer),
          (opened) => unsubscribed(state, messageId, opened),
        );
        return Stream.fromQueue(queue);
      }),
    );

const startStreams = (state: State, handle: ChildProcessHandle) =>
  Effect.all(
    [
      Effect.addFinalizer(() => Queue.end(state.outgoing)),
      Stream.fromQueue(state.outgoing).pipe(
        Stream.encodeText,
        Stream.run(handle.stdin),
        Effect.ignore,
        Effect.ensuring(Queue.shutdown(state.outgoing)),
        Effect.forkScoped,
      ),
      Effect.forkScoped(readFrames(state, handle)),
    ],
    { discard: true },
  );

const awaitHello = (state: State, deadline: Duration.Input) =>
  Deferred.await(state.hello).pipe(
    Effect.timeoutOrElse({
      duration: deadline,
      orElse: () =>
        Effect.fail(
          new BridgeError({
            message: "The bridge did not greet in time.",
            reason: "deadline_exceeded",
          }),
        ),
    }),
  );

/** The SDK's Promise facade over the bridge; an abort signal cancels the wait. */
const transportFor = (state: State): MaiaTransport => ({
  request: (envelope, requestOptions) =>
    Effect.runPromise(request(state, envelope), {
      ...(requestOptions?.signal === undefined
        ? {}
        : { signal: requestOptions.signal }),
    }),
});

export const makeState: Effect.Effect<State> = Effect.gen(function* () {
  return {
    cancelled: new Set(),
    closed: false,
    hello: yield* Deferred.make<BridgeHello, BridgeError>(),
    outgoing: yield* Queue.bounded<string, Cause.Done>(
      MAX_BRIDGE_IN_FLIGHT * 2,
    ),
    pending: new Map(),
    silent: new Set(),
    streams: new Map(),
  };
});

/**
 * Speaks the bridge protocol over a spawned `maia-node bridge` (for example
 * `ssh <host> <launcher>`). It waits for the ready frame, then exposes the
 * Node's client over it. The caller spawns the process (this module never
 * runs ssh). Closing the scope ends standard input, which drains and stops
 * the remote bridge.
 */
export const openNodeBridge = (
  handle: ChildProcessHandle,
  options: { readonly helloDeadline?: Duration.Input } = {},
): Effect.Effect<NodeBridge, BridgeError, Scope.Scope> =>
  Effect.gen(function* () {
    const state = yield* makeState;
    yield* startStreams(state, handle);
    const hello = yield* awaitHello(
      state,
      options.helloDeadline ?? DEFAULT_HELLO_DEADLINE,
    );
    return {
      attachSession: attachSessionOver(state),
      client: clientOver(state),
      closed: Effect.sync(() => state.closed),
      coordinator: clientOver(state, "coordinator"),
      coordinatorAttachSession: attachSessionOver(state, "coordinator"),
      hello,
      transport: transportFor(state),
    };
  });
