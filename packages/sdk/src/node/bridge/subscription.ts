import {
  type BridgeRequestFrame,
  MAIA_PROTOCOL_VERSION,
  MAX_BRIDGE_STREAMS,
  NODE_API_SCHEMA_VERSION,
  type SessionAttachFrame,
} from "@maiaos/protocol";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { MaiaClientError } from "../../request/index.js";
import type { SessionAttachRequest } from "../transport/index.js";

import { encodeFrame } from "./frame/index.js";
import { outgoingLine } from "./request.js";
import {
  type NodeBridge,
  notSent,
  type State,
  type StreamQueue,
} from "./state.js";

/** Frames one stream holds for a reader; a reader further behind loses the stream, not the bridge. */
const MAX_STREAM_BUFFERED_FRAMES = 256;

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
