import {
  NODE_API_WEBSOCKET_CLOSE_CODES,
  nodeApiObservationFrameSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import { closeSocket } from "../events-watch/index.js";

import {
  type GapFrame,
  makeGapFrame,
  makeResetFrame,
  sendFrame,
} from "./frames.js";
import {
  type CursorClaims,
  type CursorResetReason,
  type ObservationSession,
  POLICY_REVISION,
  principalOf,
  RECOVERY_READ_DEADLINE,
} from "./model.js";

export const resetReason = (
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

export const rejectReset = (
  session: ObservationSession,
  reason: CursorResetReason,
) =>
  sendFrame(session.socket, makeResetFrame(session, reason)).pipe(
    Effect.andThen(
      closeSocket(
        session.socket,
        NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
        reason,
      ),
    ),
  );

export const validateGapFrame = (frame: GapFrame) =>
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

export const readRecoveryBounds = (session: ObservationSession) =>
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

export const admitResumeCursor = Effect.fn("NodeApiObservation.admitResume")(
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
