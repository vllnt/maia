import {
  changeFromFrame,
  type NodeChange,
  NodeChanges,
  PresentationError,
  unavailableNodeChangesLayer,
} from "@maiaos/client-core/presentation";
import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_SCHEMA_VERSION,
  nodeApiObservationFrameSchema,
} from "@maiaos/sdk";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Cause, Effect, Layer, Queue, Schema, Stream } from "effect";

import { nextCompactId } from "../runtime/index.ts";

/** What the native relay sends: one raw Node frame, or why the relay closed. */
export type ObservationRelayEvent =
  | { readonly kind: "closed"; readonly reason: string }
  | { readonly kind: "frame"; readonly text: string };

type Invoke = typeof invoke;
type ChangeQueue = Queue.Queue<NodeChange, Cause.Done | PresentationError>;

const utf8 = new TextEncoder();
const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

/** The renderer never sees the credential; the native relay adds it. */
export const observationSubscribe = (
  messageId: string,
  instanceId: string,
) => ({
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

const decodeFrame = (text: string, messageId: string) => {
  if (utf8.encode(text).byteLength > MAX_NODE_API_OBSERVATION_FRAME_BYTES)
    throw new PresentationError("invalid");
  const frame = nodeApiObservationFrameSchema.parse(decodeJson(text));
  if (frame.correlationId !== messageId) throw new PresentationError("invalid");
  return frame;
};

/** Offers a frame's change; a terminal frame ends this subscription. */
export const relayToQueue = (
  queue: ChangeQueue,
  messageId: string,
  event: ObservationRelayEvent,
): void => {
  if (event.kind === "closed") {
    Queue.failCauseUnsafe(queue, Cause.fail(new PresentationError("offline")));
    return;
  }
  try {
    const frame = decodeFrame(event.text, messageId);
    const change = changeFromFrame(frame);
    if (change !== undefined) Queue.offerUnsafe(queue, change);
    if (frame.terminal) Queue.endUnsafe(queue);
  } catch {
    Queue.failCauseUnsafe(queue, Cause.fail(new PresentationError("invalid")));
  }
};

const subscribe = (bridge: Invoke, queue: ChangeQueue, instanceId: string) =>
  Effect.flatMap(nextCompactId("observation"), (subscriptionId) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        catch: () => new PresentationError("offline"),
        try: () => {
          const frames = new Channel<ObservationRelayEvent>((event) => {
            relayToQueue(queue, subscriptionId, event);
          });
          return bridge("observation_subscribe", {
            frames,
            subscribe: observationSubscribe(subscriptionId, instanceId),
            subscriptionId,
          });
        },
      }),
      () =>
        Effect.ignore(
          Effect.tryPromise(() =>
            bridge("observation_cancel", { subscriptionId }),
          ),
        ),
    ),
  );

const makeDesktopNodeChanges = (bridge: Invoke) => ({
  watch: (instanceId: string): Stream.Stream<NodeChange, PresentationError> =>
    Stream.callback<NodeChange, PresentationError>((queue) =>
      subscribe(bridge, queue, instanceId),
    ),
});

export const createDesktopNodeChangesLayer = () =>
  "__TAURI_INTERNALS__" in globalThis
    ? Layer.succeed(NodeChanges, makeDesktopNodeChanges(invoke))
    : unavailableNodeChangesLayer;
