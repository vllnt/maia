import {
  type BridgeRequestFrame,
  type BridgeServerFrame,
  localNodeOperationErrorCodeSchema,
  type LocalNodeStatusResult,
  localNodeStatusResultSchema,
  MAX_BRIDGE_FRAME_BYTES,
  MAX_BRIDGE_IN_FLIGHT,
  type ProtocolRequestEnvelope,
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

import {
  decodeServerFrame,
  encodeFrame,
  failureRemoteError,
  type FrameLine,
  splitFrameLines,
} from "./bridge-frame.js";

const DEFAULT_HELLO_DEADLINE = Duration.seconds(20);
/** The loopback transport behind the bridge stops at 5 s; SSH adds a margin. */
const REQUEST_DEADLINE = Duration.seconds(15);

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

type State = {
  closed: boolean;
  readonly hello: Deferred.Deferred<BridgeHello, BridgeError>;
  readonly outgoing: Queue.Queue<string, Cause.Done>;
  readonly pending: Map<string, Deferred.Deferred<unknown, MaiaClientError>>;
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

const settle = (state: State, frame: BridgeServerFrame) => {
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

/** Fails every waiting caller once the bridge's output ends. */
const close = (state: State) =>
  Effect.suspend(() => {
    state.closed = true;
    const waiting = [...state.pending.values()];
    state.pending.clear();
    return Effect.all(
      [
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
    Effect.ensuring(close(state)),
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
    const deferred = yield* Deferred.make<unknown, MaiaClientError>();
    state.pending.set(envelope.messageId, deferred);
    const sent = yield* Queue.offer(
      state.outgoing,
      encodeFrame({
        envelope: { ...envelope },
        ...(principal === undefined ? {} : { principal }),
        type: "request",
      }),
    );
    return sent
      ? yield* Deferred.await(deferred)
      : yield* Effect.fail(notSent());
  }).pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE,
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
    const state: State = {
      closed: false,
      hello: yield* Deferred.make<BridgeHello, BridgeError>(),
      outgoing: yield* Queue.bounded<string, Cause.Done>(
        MAX_BRIDGE_IN_FLIGHT * 2,
      ),
      pending: new Map(),
    };
    yield* startStreams(state, handle);
    const hello = yield* awaitHello(
      state,
      options.helloDeadline ?? DEFAULT_HELLO_DEADLINE,
    );
    return {
      client: clientOver(state),
      closed: Effect.sync(() => state.closed),
      coordinator: clientOver(state, "coordinator"),
      hello,
      transport: transportFor(state),
    };
  });
