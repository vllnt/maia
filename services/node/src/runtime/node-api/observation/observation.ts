import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

import type * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  type EventsWatchSubscribe,
  eventsWatchSubscribeSchema,
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  type NodeApiObservationCheckpoint,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
  type NodeApiObservationRecord,
  type NodeApiObservationScope,
  type NodeApiObservationSubscribe,
  nodeApiObservationSubscribeSchema,
  SESSION_ROLE_DENIED_ERROR_CODE,
  type SessionAttachSubscribe,
  sessionAttachSubscribeSchema,
} from "@maiaos/protocol";
import { Deferred, Duration, Effect, Option, Ref, Schema } from "effect";

import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
  toProtocolError,
} from "../../errors/index.js";
import {
  isPanelSecret,
  type NodeApiPanelSessions,
  panelSessionEnded,
} from "../panel/index.js";
import {
  localNodeCredentialsMatch,
  pairingRoleOpensStream,
} from "../request/index.js";

import {
  serveSessionAttach,
  type SessionAttachInput,
} from "./events-watch/index.js";
import { serveEventsWatch } from "./events-watch/index.js";
import {
  closeSocket,
  heartbeatDeadline,
  heartbeatGuard,
  monotonicMillis,
  websocketClosed,
} from "./events-watch/index.js";
import {
  PairingRevocation,
  writeNodeApiObservationText,
} from "./events-watch/index.js";
import { serveNodeApiObservationPongs } from "./pong.js";

/** The operator's bearer, the principal an observation opens as unless its transport names another. */
const OPERATOR_PRINCIPAL_ID = "principal_local";
const POLICY_REVISION = "0";
const SUBSCRIBE_DEADLINE = "5 seconds";
const RECOVERY_READ_DEADLINE = "1 second";
const CURSOR_PREFIX = "scur_";

const cursorClaimsSchema = Schema.Struct({
  eventCursor: Schema.String.check(Schema.isPattern(/^(?:0|[1-9]\d*)$/u)),
  instanceId: Schema.String,
  policyRevision: Schema.String.check(Schema.isPattern(/^(?:0|[1-9]\d*)$/u)),
  principalId: Schema.String,
  scopeDigest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  version: Schema.Literal(1),
});
type CursorClaims = typeof cursorClaimsSchema.Type;
const decodeCursorClaims = Schema.decodeUnknownSync(cursorClaimsSchema);

export type NodeApiObservationInput = {
  /**
   * Takes the slots of an established stream once its subscription
   * authenticated, runs it and answers true; answers false when they are full.
   * Absent, the stream runs without slots.
   */
  readonly admit?: (stream: Effect.Effect<void>) => Effect.Effect<boolean>;
  /** The Session item streams `session.attach` reads; without them, attach fails. */
  readonly attach?: SessionAttachInput;
  readonly cursorSigningKey: Uint8Array;
  /** `journalReader` serves `events.watch`; without it, that stream fails. */
  readonly database: Pick<
    NodeDatabaseResource,
    "listObservationRecords" | "observationCommits" | "readEventJournalSnapshot"
  > &
    Partial<Pick<NodeDatabaseResource, "journalReader">>;
  readonly instanceId: string;
  readonly localCredential: string;
  /**
   * The principal that opened the socket; a cursor names it and resumes for
   * it alone. Absent, the operator's bearer.
   */
  readonly principalId?: string;
  /**
   * Resolves a paired client's credential, presented as the subscription's
   * token, to its live role; a code, a revoked, expired or unknown secret
   * fails. Absent, a socket opens with its own credential alone.
   */
  readonly resolvePairedCredential?:
    NodeApiPanelSessions["resolve"] | undefined;
  /**
   * The pairing role of the principal that opened the socket, which decides
   * the streams it opens. Absent, the operator's bearer, which opens each.
   */
  readonly role?: "operator" | "reader";
};

type ObservationSession = {
  readonly correlationId: string;
  readonly coverage: NodeApiObservationCheckpoint["coverage"];
  readonly input: NodeApiObservationInput;
  readonly maxBatchRecords: number;
  readonly scopeDigest: string;
  readonly scopes: readonly NodeApiObservationScope[];
  readonly socket: NodeWS.WebSocket;
  readonly streamId: string;
};

const principalOf = (session: ObservationSession) =>
  session.input.principalId ?? OPERATOR_PRINCIPAL_ID;

type ObservationPosition = {
  readonly eventCursor: string;
  readonly sequence: bigint;
};

type ObservationProgress = Ref.Ref<ObservationPosition>;

type CursorResetReason = Extract<
  NodeApiObservationFrame,
  { readonly kind: "reset" }
>["data"]["reason"];

// Identifiers may contain colons; delimited strings can alias distinct scopes.
const scopeKey = (scope: NodeApiObservationScope): string =>
  JSON.stringify(
    scope.kind === "node"
      ? ["node", scope.instanceId]
      : ["aggregate", scope.aggregateType, scope.aggregateId],
  );

const digestScopes = (scopes: readonly NodeApiObservationScope[]): string => {
  const canonical = [...scopes].map(scopeKey).sort().join("\n");
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
};

const signCursorClaims = (claims: CursorClaims, secret: Uint8Array): string => {
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString(
    "base64url",
  );
  const signature = createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  return `${CURSOR_PREFIX}${Buffer.from(`${payload}.${signature}`, "utf8").toString("base64url")}`;
};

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

const checkpoint = (
  session: ObservationSession,
  eventCursor: string,
): NodeApiObservationCheckpoint => ({
  coverage: session.coverage,
  cursor: signCursorClaims(
    {
      eventCursor,
      instanceId: session.input.instanceId,
      policyRevision: POLICY_REVISION,
      principalId: principalOf(session),
      scopeDigest: session.scopeDigest,
      version: 1,
    },
    session.input.cursorSigningKey,
  ),
  eventCursor,
  instanceId: session.input.instanceId,
  policyRevision: POLICY_REVISION,
  principalId: principalOf(session),
  scopeDigest: session.scopeDigest,
});

// Own native errors even when no subscription receiver or writer is active.
// Peer termination cancels initial reads, streaming, and terminal recovery.
const awaitSocketEnd = (socket: NodeWS.WebSocket): Effect.Effect<void> =>
  Effect.callback((resume) => {
    const finish = (): void => {
      resume(Effect.void);
    };
    socket.on("close", finish);
    socket.on("error", finish);
    if (websocketClosed(socket)) finish();
    return Effect.sync(() => {
      socket.off("close", finish);
      socket.off("error", finish);
    });
  });

const sendFrame = (
  socket: NodeWS.WebSocket,
  frame: NodeApiObservationFrame,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "internal_error",
        "The Node API observation frame is invalid.",
      ),
    try: () => JSON.stringify(nodeApiObservationFrameSchema.parse(frame)),
  }).pipe(Effect.flatMap((text) => writeNodeApiObservationText(socket, text)));

/** The first message names the stream: observation or one Session attach. */
type StreamSubscribe =
  | {
      readonly operationId: "events.watch";
      readonly subscribe: EventsWatchSubscribe;
    }
  | {
      readonly operationId: "observe.events";
      readonly subscribe: NodeApiObservationSubscribe;
    }
  | {
      readonly operationId: "session.attach";
      readonly subscribe: SessionAttachSubscribe;
    };

type SubscribeResume = (
  effect: Effect.Effect<StreamSubscribe, NodeRuntimeError>,
) => void;

const subscribeOperationId = (value: unknown): unknown =>
  typeof value === "object" && value !== null && "operationId" in value
    ? value.operationId
    : undefined;

const parseSubscribe = (value: unknown): StreamSubscribe => {
  const operationId = subscribeOperationId(value);
  if (operationId === "session.attach")
    return {
      operationId,
      subscribe: sessionAttachSubscribeSchema.parse(value),
    };
  if (operationId === "events.watch")
    return {
      operationId,
      subscribe: eventsWatchSubscribeSchema.parse(value),
    };
  return {
    operationId: "observe.events",
    subscribe: nodeApiObservationSubscribeSchema.parse(value),
  };
};

const rawDataBytes = (data: NodeWS.RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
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

const makeResetFrame = (
  session: ObservationSession,
  reason: CursorResetReason,
): NodeApiObservationFrame => ({
  correlationId: session.correlationId,
  data: {
    current: {
      instanceId: session.input.instanceId,
      policyRevision: POLICY_REVISION,
      principalId: principalOf(session),
      scopeDigest: session.scopeDigest,
    },
    reason,
    recovery: "reauthenticate-and-resnapshot",
  },
  kind: "reset",
  operationId: "observe.events",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  sequence: "0",
  streamId: session.streamId,
  terminal: true,
});

const resetReason = (
  claims: CursorClaims | undefined,
  session: ObservationSession,
): CursorResetReason | undefined => {
  if (claims === undefined) return "cursor_invalid";
  if (claims.instanceId !== session.input.instanceId) return "epoch_changed";
  if (claims.principalId !== principalOf(session)) return "principal_changed";
  if (claims.policyRevision !== POLICY_REVISION) return "policy_changed";
  if (claims.scopeDigest !== session.scopeDigest) return "scope_changed";
  return;
};

const rejectReset = (session: ObservationSession, reason: CursorResetReason) =>
  sendFrame(session.socket, makeResetFrame(session, reason)).pipe(
    Effect.andThen(
      closeSocket(
        session.socket,
        NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
        reason,
      ),
    ),
  );

const aggregateScopes = (scopes: readonly NodeApiObservationScope[]) =>
  scopes.flatMap((scope) =>
    scope.kind === "aggregate"
      ? [
          {
            aggregateId: scope.aggregateId,
            aggregateType: scope.aggregateType,
          },
        ]
      : [],
  );

const sendInitialSnapshot = Effect.fn("NodeApiObservation.sendSnapshot")(
  function* (session: ObservationSession) {
    const snapshot = yield* session.input.database.readEventJournalSnapshot(
      aggregateScopes(session.scopes),
    );
    yield* sendFrame(session.socket, {
      checkpoint: checkpoint(session, snapshot.eventCursor),
      correlationId: session.correlationId,
      data: { aggregates: snapshot.aggregates },
      kind: "snapshot",
      operationId: "observe.events",
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
      sequence: "0",
      streamId: session.streamId,
      terminal: false,
    });
    return snapshot.eventCursor;
  },
);

const matchesScope = (
  event: {
    readonly aggregateId: string;
    readonly aggregateType: string;
  },
  session: ObservationSession,
): boolean =>
  session.scopes.some(
    (scope) =>
      scope.kind === "node" ||
      (scope.aggregateId === event.aggregateId &&
        scope.aggregateType === event.aggregateType),
  );

// The heartbeat proves liveness and publishes filtered progress. Each one falls
// due one interval after the last frame; wakes for filtered commits leave that
// deadline in place.
type StreamStep = {
  readonly heartbeatDueAt: number;
  readonly position: ObservationPosition;
};

const sendHeartbeatFrame = Effect.fn("NodeApiObservation.sendHeartbeat")(
  function* (
    session: ObservationSession,
    progress: ObservationProgress,
    position: ObservationPosition,
  ) {
    const sequence = position.sequence + 1n;
    yield* sendFrame(session.socket, {
      checkpoint: checkpoint(session, position.eventCursor),
      correlationId: session.correlationId,
      data: {},
      kind: "heartbeat",
      operationId: "observe.events",
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
      sequence: sequence.toString(),
      streamId: session.streamId,
      terminal: false,
    });
    const next = { ...position, sequence };
    yield* Ref.set(progress, next);
    return next;
  },
);

type EventFrameInput = {
  readonly events: readonly NodeApiObservationRecord[];
  readonly position: ObservationPosition;
  readonly progress: ObservationProgress;
};

const sendEventFrame = Effect.fn("NodeApiObservation.sendEvents")(function* (
  session: ObservationSession,
  input: EventFrameInput,
) {
  const eventCursor =
    input.events.at(-1)?.eventCursor ?? input.position.eventCursor;
  const records = input.events.filter((event) => matchesScope(event, session));
  if (records.length === 0) {
    yield* Effect.yieldNow;
    return { ...input.position, eventCursor };
  }
  const sequence = input.position.sequence + 1n;
  yield* sendFrame(session.socket, {
    checkpoint: checkpoint(session, eventCursor),
    correlationId: session.correlationId,
    data: { records },
    kind: "event",
    operationId: "observe.events",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    sequence: sequence.toString(),
    streamId: session.streamId,
    terminal: false,
  });
  const next = { eventCursor, sequence };
  yield* Ref.set(input.progress, next);
  return next;
});

// An idle reader waits for the next journal commit, not for the heartbeat. The
// wake carries no records; the loop re-reads SQLite from its own cursor.
type IdleInput = {
  readonly generation: number;
  readonly progress: ObservationProgress;
  readonly step: StreamStep;
};

const awaitCommitOrHeartbeat = Effect.fn("NodeApiObservation.awaitCommit")(
  function* (
    session: ObservationSession,
    { generation, progress, step }: IdleInput,
  ): Effect.fn.Return<StreamStep, NodeRuntimeError> {
    const remaining = step.heartbeatDueAt - (yield* monotonicMillis);
    // A due heartbeat goes first, so a stream of wakes cannot starve it.
    const committed =
      remaining > 0 &&
      (yield* session.input.database.observationCommits
        .awaitAfter(generation)
        .pipe(
          Effect.as(true),
          Effect.timeoutOrElse({
            duration: Duration.millis(remaining),
            orElse: () => Effect.succeed(false),
          }),
        ));
    // A closing peer gets no more reads; its close ends the session.
    if (committed) {
      return websocketClosed(session.socket) ? yield* Effect.never : step;
    }
    const position = yield* sendHeartbeatFrame(
      session,
      progress,
      step.position,
    );
    return { heartbeatDueAt: yield* heartbeatDeadline, position };
  },
);

const sendEventPage = Effect.fn("NodeApiObservation.sendEventPage")(function* (
  session: ObservationSession,
  progress: ObservationProgress,
  step: StreamStep,
): Effect.fn.Return<StreamStep, NodeRuntimeError> {
  // Read the generation first: a commit this page misses then ends the wait.
  const generation =
    yield* session.input.database.observationCommits.generation;
  const events = yield* session.input.database.listObservationRecords({
    afterCursor: step.position.eventCursor,
    limit: session.maxBatchRecords,
  });
  if (events.length === 0) {
    return yield* awaitCommitOrHeartbeat(session, {
      generation,
      progress,
      step,
    });
  }
  const position = yield* sendEventFrame(session, {
    events,
    position: step.position,
    progress,
  });
  return position.sequence === step.position.sequence
    ? { ...step, position }
    : { heartbeatDueAt: yield* heartbeatDeadline, position };
});

const streamEvents = (
  session: ObservationSession,
  progress: ObservationProgress,
  step: StreamStep,
): Effect.Effect<never, NodeRuntimeError> =>
  Effect.suspend(() =>
    sendEventPage(session, progress, step).pipe(
      Effect.flatMap((next) => streamEvents(session, progress, next)),
    ),
  );

const terminalErrorFrame = (
  session: ObservationSession,
  error: NodeRuntimeError,
  sequence: string,
): NodeApiObservationFrame => ({
  correlationId: session.correlationId,
  data: { error: toProtocolError(error) },
  kind: "error",
  operationId: "observe.events",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  sequence,
  streamId: session.streamId,
  terminal: true,
});

type GapFrame = Extract<NodeApiObservationFrame, { readonly kind: "gap" }>;

const makeGapFrame = (
  session: ObservationSession,
  input: {
    readonly bounds: {
      readonly eventCursor: string;
      readonly oldestAvailableEventCursor: string;
    };
    readonly position: ObservationPosition;
    readonly reason: GapFrame["data"]["reason"];
  },
): GapFrame => ({
  checkpoint: checkpoint(session, input.position.eventCursor),
  correlationId: session.correlationId,
  data: {
    headEventCursor: input.bounds.eventCursor,
    oldestAvailableEventCursor: input.bounds.oldestAvailableEventCursor,
    reason: input.reason,
    recovery: "resubscribe-without-cursor",
  },
  kind: "gap",
  operationId: "observe.events",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  sequence: (input.position.sequence + 1n).toString(),
  streamId: session.streamId,
  terminal: true,
});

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

const authenticateSubscription = (
  socket: NodeWS.WebSocket,
  input: NodeApiObservationInput,
  subscribe: NodeApiObservationSubscribe,
): Effect.Effect<boolean> =>
  localNodeCredentialsMatch(
    input.localCredential,
    subscribe.authentication.token,
  )
    ? Effect.succeed(true)
    : closeSocket(
        socket,
        NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
        "authentication_failed",
      ).pipe(Effect.as(false));

const validateGapFrame = (frame: GapFrame) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The Node API observation journal bounds are invalid.",
      ),
    try: () => {
      nodeApiObservationFrameSchema.parse(frame);
      const head = BigInt(frame.data.headEventCursor);
      const oldest = BigInt(frame.data.oldestAvailableEventCursor);
      // An empty journal is (head, head + 1); a retained one starts at 1 or later.
      if (oldest < 1n || oldest > head + 1n) {
        throw new Error("Invalid retained journal bounds.");
      }
      return frame;
    },
  });

const retainedResumeDecision = (frame: GapFrame) =>
  validateGapFrame(frame).pipe(
    Effect.map((valid) => {
      const cursor = BigInt(valid.checkpoint.eventCursor);
      const head = BigInt(valid.data.headEventCursor);
      const oldest = BigInt(valid.data.oldestAvailableEventCursor);
      if (cursor > head) return "ahead";
      return cursor + 1n < oldest ? "expired" : "retained";
    }),
  );

const readRecoveryBounds = (session: ObservationSession) =>
  session.input.database.readEventJournalSnapshot([]).pipe(
    Effect.timeout(RECOVERY_READ_DEADLINE),
    Effect.mapError((error) =>
      asNodeRuntimeError(
        error,
        "deadline_exceeded",
        "The Node API observation journal bounds deadline expired.",
      ),
    ),
  );

const admitResumeCursor = Effect.fn("NodeApiObservation.admitResume")(
  function* (
    session: ObservationSession,
    eventCursor: string,
  ): Effect.fn.Return<string | undefined, NodeRuntimeError> {
    const bounds = yield* readRecoveryBounds(session);
    const gap = makeGapFrame(session, {
      bounds,
      position: { eventCursor, sequence: -1n },
      reason: "cursor_expired",
    });
    const decision = yield* retainedResumeDecision(gap);
    if (decision === "retained") return eventCursor;
    yield* decision === "ahead"
      ? rejectReset(session, "cursor_invalid")
      : sendFrame(session.socket, gap).pipe(
          Effect.andThen(
            closeSocket(
              session.socket,
              NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
              "cursor_expired",
            ),
          ),
        );
    return;
  },
);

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

const runObservationStream = Effect.fn("NodeApiObservation.stream")(function* (
  session: ObservationSession,
  eventCursor: string,
) {
  const progress = yield* Ref.make<ObservationPosition>({
    eventCursor,
    sequence: 0n,
  });
  const stream = Effect.raceFirst(
    streamEvents(session, progress, {
      heartbeatDueAt: yield* heartbeatDeadline,
      position: { eventCursor, sequence: 0n },
    }),
    heartbeatGuard(session.socket),
  );
  yield* stream.pipe(
    Effect.catch((error) =>
      Ref.get(progress).pipe(
        Effect.flatMap((position) =>
          handleSessionFailure({
            error,
            position,
            session,
          }),
        ),
      ),
    ),
  );
});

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

const closeCodeForError = (error: NodeRuntimeError): number => {
  if (error.code === "authentication_failed") {
    return NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed;
  }
  if (error.code === "saturated") {
    return NODE_API_WEBSOCKET_CLOSE_CODES.saturated;
  }
  return NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid;
};

type SessionFailureInput = {
  readonly error: NodeRuntimeError;
  readonly position: ObservationPosition;
  readonly session: ObservationSession;
};

const terminalFailureFrame = Effect.fn("NodeApiObservation.terminalFailure")(
  function* (
    session: ObservationSession,
    position: ObservationPosition,
    error: NodeRuntimeError,
  ) {
    // Initialization's negative sequence has no established checkpoint to recover.
    if (error.code !== "saturated" || position.sequence < 0n) {
      return terminalErrorFrame(
        session,
        error,
        (position.sequence + 1n).toString(),
      );
    }
    return yield* readRecoveryBounds(session).pipe(
      Effect.map((bounds) =>
        makeGapFrame(session, { bounds, position, reason: "backpressure" }),
      ),
      Effect.flatMap(validateGapFrame),
      Effect.catch(() =>
        Effect.succeed(
          terminalErrorFrame(
            session,
            error,
            (position.sequence + 1n).toString(),
          ),
        ),
      ),
    );
  },
);

const handleSessionFailure = ({
  error,
  position,
  session,
}: SessionFailureInput) =>
  Effect.suspend(() =>
    websocketClosed(session.socket)
      ? Effect.void
      : terminalFailureFrame(session, position, error).pipe(
          Effect.flatMap((frame) => sendFrame(session.socket, frame)),
          Effect.ignore,
          Effect.andThen(
            closeSocket(session.socket, closeCodeForError(error), error.code),
          ),
        ),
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

/** A paired client's principal: a digest of its credential, so a cursor names the pairing and never the secret. */
const pairedPrincipalId = (token: string) =>
  `principal_paired_${createHash("sha256").update(`paired:${token}`).digest("hex").slice(0, 32)}`;

/**
 * The socket's input as the subscription's token opens it: the operator's
 * bearer or the socket's own credential unchanged, or a paired client's live
 * credential within its role; none for any other token. A panel socket,
 * which holds a role already, never takes another.
 */
const openedInput = (input: NodeApiObservationInput, token: string) => {
  const resolve = input.resolvePairedCredential;
  if (localNodeCredentialsMatch(input.localCredential, token))
    return Effect.succeed(Option.some(input));
  if (
    input.role !== undefined ||
    resolve === undefined ||
    !isPanelSecret(token)
  )
    return Effect.succeed(Option.none<NodeApiObservationInput>());
  return resolve(token).pipe(
    Effect.map(({ role }) =>
      Option.some<NodeApiObservationInput>({
        ...input,
        localCredential: token,
        principalId: pairedPrincipalId(token),
        role,
      }),
    ),
    Effect.orElseSucceed(() => Option.none<NodeApiObservationInput>()),
  );
};

/** Watches the credential while its admitted stream is running. */
const untilPairingEnds = (
  stream: Effect.Effect<void>,
  input: NodeApiObservationInput,
  revoked: Deferred.Deferred<boolean>,
) => {
  const resolve = input.resolvePairedCredential;
  if (resolve === undefined) return stream;
  return Effect.scoped(
    panelSessionEnded(
      input.database.observationCommits,
      { resolve },
      input.localCredential,
    ).pipe(
      Effect.andThen(Deferred.succeed(revoked, true)),
      Effect.forkScoped,
      Effect.andThen(stream),
    ),
  );
};

/** Closes the socket of a subscription that opens no stream. */
const refuse = (socket: NodeWS.WebSocket, code: number, reason: string) =>
  Effect.as(
    closeSocket(socket, code, reason),
    Option.none<Effect.Effect<void>>(),
  );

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
