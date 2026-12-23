import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  type NodeApiObservationRecord,
  type NodeApiObservationScope,
} from "@maiaos/protocol";
import { Duration, Effect, Ref } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";
import {
  heartbeatDeadline,
  monotonicMillis,
  websocketClosed,
} from "../events-watch/index.js";

import { sendFrame } from "./frames.js";
import {
  checkpoint,
  type ObservationPosition,
  type ObservationProgress,
  type ObservationSession,
} from "./model.js";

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

export const sendInitialSnapshot = Effect.fn("NodeApiObservation.sendSnapshot")(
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

export const streamEvents = (
  session: ObservationSession,
  progress: ObservationProgress,
  step: StreamStep,
): Effect.Effect<never, NodeRuntimeError> =>
  Effect.suspend(() =>
    sendEventPage(session, progress, step).pipe(
      Effect.flatMap((next) => streamEvents(session, progress, next)),
    ),
  );
