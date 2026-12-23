import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import type * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  type NodeApiObservationSubscribe,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Deferred, Effect, Option } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";
import { pairingRoleOpensStream } from "../request/index.js";

import { serveSessionAttach } from "./events-watch/index.js";
import { serveEventsWatch } from "./events-watch/index.js";
import { closeSocket } from "./events-watch/index.js";
import { PairingRevocation } from "./events-watch/index.js";
import {
  admitResumeCursor,
  authenticateSubscription,
  awaitSocketEnd,
  closeCodeForError,
  CURSOR_PREFIX,
  type CursorClaims,
  decodeCursorClaims,
  digestScopes,
  handleSessionFailure,
  type NodeApiObservationInput,
  type ObservationSession,
  openedInput,
  parseSubscribe,
  rawDataBytes,
  refuse,
  rejectReset,
  resetReason,
  runObservationStream,
  sendInitialSnapshot,
  type StreamSubscribe,
  SUBSCRIBE_DEADLINE,
  type SubscribeResume,
  untilPairingEnds,
} from "./observation/index.js";
import { serveNodeApiObservationPongs } from "./pong.js";
export { type NodeApiObservationInput } from "./observation/index.js";

const decodeSignedCursor = (
  cursor: string,
  secret: Uint8Array,
): CursorClaims | undefined => {
  try {
    const encoded = cursor.slice(CURSOR_PREFIX.length);
    const decoded = Buffer.from(encoded, "base64url");
    if (decoded.toString("base64url") !== encoded) return;
    const signed = decoded.toString("utf8");
    const separator = signed.lastIndexOf(".");
    if (separator <= 0) return;
    const payload = signed.slice(0, separator);
    const provided = Buffer.from(signed.slice(separator + 1), "base64url");
    const expected = createHmac("sha256", secret).update(payload).digest();
    if (
      provided.byteLength !== expected.byteLength ||
      !timingSafeEqual(provided, expected)
    ) {
      return;
    }
    const payloadBytes = Buffer.from(payload, "base64url");
    if (payloadBytes.toString("base64url") !== payload) return;
    return decodeCursorClaims(JSON.parse(payloadBytes.toString("utf8")));
  } catch {
    return;
  }
};

const decodeSubscribe = (
  data: NodeWS.RawData,
  binary: boolean,
): Effect.Effect<StreamSubscribe, NodeRuntimeError> => {
  const bytes = rawDataBytes(data);
  if (binary || bytes.byteLength > MAX_NODE_API_OBSERVATION_FRAME_BYTES) {
    const code =
      bytes.byteLength > MAX_NODE_API_OBSERVATION_FRAME_BYTES
        ? "frame_too_large"
        : "frame_invalid";
    return Effect.fail(
      makeNodeRuntimeError(
        code,
        "The Node API observation subscription is invalid.",
      ),
    );
  }
  return Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "frame_invalid",
        "The Node API observation subscription is invalid.",
      ),
    try: () => parseSubscribe(JSON.parse(bytes.toString("utf8")) as unknown),
  });
};

class SubscribeReceiver {
  readonly onClose = (): void => {
    this.settle(
      Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The Node API observation connection closed before subscription.",
          true,
        ),
      ),
    );
  };

  readonly onError = (error: Error): void => {
    this.settle(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The Node API observation connection failed before subscription.",
        ),
      ),
    );
  };

  readonly onMessage = (data: NodeWS.RawData, binary: boolean): void => {
    this.settle(decodeSubscribe(data, binary));
  };

  constructor(
    private readonly socket: NodeWS.WebSocket,
    private readonly resume: SubscribeResume,
  ) {}

  register(): Effect.Effect<unknown> {
    this.socket.once("close", this.onClose);
    this.socket.once("error", this.onError);
    this.socket.once("message", this.onMessage);
    return Effect.sync(() => {
      this.cleanup();
    });
  }

  private cleanup(): void {
    this.socket.off("close", this.onClose);
    this.socket.off("error", this.onError);
    this.socket.off("message", this.onMessage);
  }

  private settle(
    effect: Effect.Effect<StreamSubscribe, NodeRuntimeError>,
  ): void {
    this.cleanup();
    this.resume(effect);
  }
}

const receiveSubscribe = (
  socket: NodeWS.WebSocket,
): Effect.Effect<StreamSubscribe, NodeRuntimeError> =>
  Effect.callback<StreamSubscribe, NodeRuntimeError>((resume) =>
    new SubscribeReceiver(socket, resume).register(),
  ).pipe(
    Effect.timeout(SUBSCRIBE_DEADLINE),
    Effect.mapError((error) =>
      asNodeRuntimeError(
        error,
        "deadline_exceeded",
        "The Node API observation subscription deadline expired.",
      ),
    ),
  );

const makeSession = (
  socket: NodeWS.WebSocket,
  input: NodeApiObservationInput,
  subscribe: NodeApiObservationSubscribe,
): ObservationSession => ({
  correlationId: subscribe.messageId,
  coverage: subscribe.parameters.scopes.some((scope) => scope.kind === "node")
    ? "filtered"
    : "complete",
  input,
  maxBatchRecords: Math.min(
    subscribe.parameters.maxBatchRecords,
    MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  ),
  scopeDigest: digestScopes(subscribe.parameters.scopes),
  scopes: subscribe.parameters.scopes,
  socket,
  streamId: `stream_${randomUUID().replaceAll("-", "")}`,
});

const resolveStartCursor = Effect.fn("NodeApiObservation.resolveCursor")(
  function* (
    session: ObservationSession,
    afterCursor: string | undefined,
  ): Effect.fn.Return<string | undefined, NodeRuntimeError> {
    if (afterCursor === undefined) return yield* sendInitialSnapshot(session);
    const claims = decodeSignedCursor(
      afterCursor,
      session.input.cursorSigningKey,
    );
    const reason = resetReason(claims, session);
    if (reason === undefined && claims !== undefined)
      return yield* admitResumeCursor(session, claims.eventCursor);
    yield* rejectReset(session, reason ?? "cursor_invalid");
    return;
  },
);

const initializeSession = Effect.fn("NodeApiObservation.initializeSession")(
  function* (session: ObservationSession, afterCursor: string | undefined) {
    const wrongNode = session.scopes.some(
      (scope) =>
        scope.kind === "node" && scope.instanceId !== session.input.instanceId,
    );
    if (wrongNode) {
      yield* rejectReset(session, "epoch_changed");
      return;
    }
    const eventCursor = yield* resolveStartCursor(session, afterCursor);
    if (eventCursor !== undefined)
      yield* runObservationStream(session, eventCursor);
  },
);

const runSubscribedSession = Effect.fn("NodeApiObservation.runSubscribed")(
  function* (
    socket: NodeWS.WebSocket,
    input: NodeApiObservationInput,
    subscribe: NodeApiObservationSubscribe,
  ) {
    if (!(yield* authenticateSubscription(socket, input, subscribe))) return;
    const session = makeSession(socket, input, subscribe);
    yield* initializeSession(session, subscribe.parameters.afterCursor).pipe(
      Effect.catch((error) =>
        handleSessionFailure({
          error,
          position: { eventCursor: "0", sequence: -1n },
          session,
        }),
      ),
    );
  },
);

const serveStream = (
  socket: NodeWS.WebSocket,
  input: NodeApiObservationInput,
  subscribe: StreamSubscribe,
): Effect.Effect<void> => {
  if (subscribe.operationId === "session.attach")
    return serveSessionAttach(socket, {
      ...(input.attach === undefined ? {} : { attach: input.attach }),
      localCredential: input.localCredential,
      subscribe: subscribe.subscribe,
    });
  if (subscribe.operationId === "events.watch")
    return serveEventsWatch(socket, {
      database: input.database,
      localCredential: input.localCredential,
      subscribe: subscribe.subscribe,
    });
  return runSubscribedSession(socket, input, subscribe.subscribe);
};

/**
 * The stream a subscription opens, as the operator's bearer, the socket's own
 * credential or a paired client's live credential, within its role. A
 * subscription that fails either check closes the socket and opens none.
 */
const openStream = Effect.fn("NodeApiObservation.open")(function* (
  socket: NodeWS.WebSocket,
  input: NodeApiObservationInput,
  subscribe: StreamSubscribe,
) {
  const { token } = subscribe.subscribe.authentication;
  const opened = yield* openedInput(input, token);
  if (Option.isNone(opened))
    return yield* refuse(
      socket,
      NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
      "authentication_failed",
    );
  const { role } = opened.value;
  if (
    role !== undefined &&
    !pairingRoleOpensStream(role, subscribe.operationId)
  )
    return yield* refuse(
      socket,
      NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
      SESSION_ROLE_DENIED_ERROR_CODE,
    );
  const served = serveStream(socket, opened.value, subscribe);
  return Option.some(
    opened.value === input
      ? served
      : untilPairingEnds(served, opened.value, yield* PairingRevocation),
  );
});

/**
 * Opens the subscription's stream before it takes the slots of an
 * established stream: a handshake that fails authentication or its role
 * never holds them.
 */
const authorizeAndServe = Effect.fn("NodeApiObservation.authorize")(function* (
  socket: NodeWS.WebSocket,
  input: NodeApiObservationInput,
  subscribe: StreamSubscribe,
) {
  const stream = yield* openStream(socket, input, subscribe);
  if (Option.isNone(stream)) return;
  if (input.admit === undefined) return yield* stream.value;
  if (!(yield* input.admit(stream.value)))
    yield* closeSocket(
      socket,
      NODE_API_WEBSOCKET_CLOSE_CODES.saturated,
      "saturated",
    );
});

const receiveAndServe = Effect.fn("NodeApiObservation.receiveAndServe")(
  function* (
    socket: NodeWS.WebSocket,
    input: NodeApiObservationInput,
  ): Effect.fn.Return<void, never, PairingRevocation> {
    const subscribe = yield* receiveSubscribe(socket).pipe(
      Effect.catch((error) =>
        // No validated subscription exists; do not fabricate a correlated frame.
        closeSocket(socket, closeCodeForError(error), error.code).pipe(
          Effect.as(false as const),
        ),
      ),
    );
    if (subscribe === false) return;
    yield* authorizeAndServe(socket, input, subscribe);
  },
);

export const serveNodeApiObservation = Effect.fn("NodeApiObservation.serve")(
  function* (
    socket: NodeWS.WebSocket,
    input: NodeApiObservationInput,
  ): Effect.fn.Return<void> {
    const revoked = yield* Deferred.make<boolean>();
    const writers = Effect.scoped(
      Effect.raceFirst(
        serveNodeApiObservationPongs(socket).pipe(Effect.ignore),
        receiveAndServe(socket, input),
      ),
    );
    // Stop all writers before closing. Keep listening for peer close and error
    // through the handshake, including while the last native write drains.
    const serving = Effect.raceFirst(
      Effect.as(writers, false),
      Deferred.await(revoked),
    ).pipe(
      Effect.flatMap((policyClose) =>
        policyClose
          ? closeSocket(
              socket,
              NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
              "policy_revoked",
            )
          : Effect.void,
      ),
    );
    yield* Effect.raceFirst(awaitSocketEnd(socket), serving).pipe(
      Effect.provideService(PairingRevocation, revoked),
    );
  },
);
