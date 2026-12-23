import { NODE_API_WEBSOCKET_CLOSE_CODES } from "@maiaos/protocol";
import { Effect, Ref } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";
import {
  closeSocket,
  heartbeatDeadline,
  heartbeatGuard,
  websocketClosed,
} from "../events-watch/index.js";

import { streamEvents } from "./events.js";
import { makeGapFrame, sendFrame, terminalErrorFrame } from "./frames.js";
import type { ObservationPosition, ObservationSession } from "./model.js";
import { readRecoveryBounds, validateGapFrame } from "./resume.js";

export const runObservationStream = Effect.fn("NodeApiObservation.stream")(
  function* (session: ObservationSession, eventCursor: string) {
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
  },
);

export const closeCodeForError = (error: NodeRuntimeError): number => {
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

export const handleSessionFailure = ({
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
