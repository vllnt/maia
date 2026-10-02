import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_SCHEMA_VERSION,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
} from "@maiaos/protocol";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { MaiaClientError } from "../request/index.js";

import type {
  NodeChange,
  NodeChangesRelayEvent,
  NodeChangesSubscribe,
  NodeChangesTransport,
} from "./node-changes.js";

type ChangeQueue = Queue.Queue<NodeChange, Cause.Done | MaiaClientError>;

const utf8 = new TextEncoder();
const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

/** The `observe.events` subscription of one Node instance; the relay adds the credential. */
export const nodeChangesSubscribe = (
  instanceId: string,
  messageId: string,
): NodeChangesSubscribe => ({
  kind: "subscribe",
  messageId,
  operationId: "observe.events",
  parameters: {
    maxBatchRecords: MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
    scopes: [{ instanceId, kind: "node" }],
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
});

/** Commits and snapshots are the frames that can leave a client's copy stale. */
export const changeFromFrame = (
  frame: NodeApiObservationFrame,
): NodeChange | undefined => {
  if (frame.kind === "event")
    return {
      aggregateTypes: frame.data.records.map((record) => record.aggregateType),
      changed: frame.data.records.map((record) => ({
        id: record.aggregateId,
        revision: record.aggregateRevision,
        type: record.aggregateType,
      })),
      kind: "records",
    };
  if (frame.kind === "snapshot") return { kind: "resync" };
  return undefined;
};

const invalidFrame = () =>
  new MaiaClientError(
    "invalid_response",
    "The Maia Node observation frame is invalid.",
  );

const decodeFrame = (
  text: string,
  messageId: string,
): NodeApiObservationFrame | undefined => {
  if (utf8.encode(text).byteLength > MAX_NODE_API_OBSERVATION_FRAME_BYTES)
    return undefined;
  const json = decodeJson(text);
  if (Option.isNone(json)) return undefined;
  const frame = nodeApiObservationFrameSchema.safeParse(json.value);
  return frame.success && frame.data.correlationId === messageId
    ? frame.data
    : undefined;
};

/** Offers a frame's change; a terminal frame ends the stream, a bad one fails it. */
const relay = (
  queue: ChangeQueue,
  messageId: string,
  event: NodeChangesRelayEvent,
): void => {
  if (event.kind === "closed") {
    Queue.failCauseUnsafe(
      queue,
      Cause.fail(
        new MaiaClientError(
          "transport_failure",
          "The Maia Node observation relay closed.",
        ),
      ),
    );
    return;
  }
  const frame = decodeFrame(event.text, messageId);
  if (frame === undefined) {
    Queue.failCauseUnsafe(queue, Cause.fail(invalidFrame()));
    return;
  }
  const change = changeFromFrame(frame);
  if (change !== undefined) Queue.offerUnsafe(queue, change);
  if (frame.terminal) Queue.endUnsafe(queue);
};

/**
 * Change signals of one Node instance over a platform relay. The stream ends
 * after a terminal frame and fails when the relay closes or sends an invalid
 * frame; a watcher resubscribes and reconciles from the next snapshot.
 */
export const watchNodeChangesStream = (
  transport: NodeChangesTransport,
  options: { readonly instanceId: string; readonly messageId: string },
): Stream.Stream<NodeChange, MaiaClientError> =>
  Stream.callback<NodeChange, MaiaClientError>((queue) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        catch: (cause) =>
          new MaiaClientError(
            "transport_failure",
            "The Maia Node observation relay could not subscribe.",
            { cause },
          ),
        try: () =>
          transport(
            nodeChangesSubscribe(options.instanceId, options.messageId),
            (event) => {
              relay(queue, options.messageId, event);
            },
          ),
      }),
      (cancel) =>
        Effect.ignore(Effect.tryPromise(() => Promise.resolve(cancel()))),
    ),
  );
