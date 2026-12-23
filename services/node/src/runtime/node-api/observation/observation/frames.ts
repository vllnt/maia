import type * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
  toProtocolError,
} from "../../../errors/index.js";
import {
  websocketClosed,
  writeNodeApiObservationText,
} from "../events-watch/index.js";

import {
  checkpoint,
  type CursorResetReason,
  type ObservationPosition,
  type ObservationSession,
  POLICY_REVISION,
  principalOf,
} from "./model.js";

// Own native errors even when no subscription receiver or writer is active.
// Peer termination cancels initial reads, streaming, and terminal recovery.
export const awaitSocketEnd = (socket: NodeWS.WebSocket): Effect.Effect<void> =>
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

export const sendFrame = (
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

export const makeResetFrame = (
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

export const terminalErrorFrame = (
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

export type GapFrame = Extract<
  NodeApiObservationFrame,
  { readonly kind: "gap" }
>;

export const makeGapFrame = (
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
