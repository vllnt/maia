import { CockpitError } from "@maiaos/client-core/cockpit";
import type {
  SessionAttach,
  SessionAttachRequest,
} from "@maiaos/client-core/session-view";
import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_SCHEMA_VERSION,
  type SessionAttachFrame,
  sessionAttachFrameSchema,
} from "@maiaos/sdk";
import { Channel, type invoke } from "@tauri-apps/api/core";
import { Cause, Effect, Queue, Schema, Stream } from "effect";

import { nextCompactId } from "../runtime/index.ts";

import type { ObservationRelayEvent } from "./observation.ts";

type Invoke = typeof invoke;
type FrameQueue = Queue.Queue<SessionAttachFrame, Cause.Done | CockpitError>;

const utf8 = new TextEncoder();
const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const attachError = (reason: CockpitError["reason"], message: string) =>
  new CockpitError({ message, operation: "session.attach", reason });

/** The renderer never sees the credential; the native relay adds it. */
export const attachSubscribe = (
  messageId: string,
  request: SessionAttachRequest,
) => ({
  kind: "subscribe",
  messageId,
  operationId: "session.attach",
  parameters: request,
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
});

const decodeFrame = (text: string, messageId: string): SessionAttachFrame => {
  if (utf8.encode(text).byteLength > MAX_NODE_API_OBSERVATION_FRAME_BYTES)
    throw attachError("invalid", "The attach frame is too large.");
  const frame = sessionAttachFrameSchema.parse(decodeJson(text));
  if (frame.correlationId !== messageId)
    throw attachError("invalid", "The attach frame answers another request.");
  return frame;
};

/** Relay closes a reattach would repeat; the others may recover. */
const REPEATING_CLOSES = new Set(["frame_invalid", "frame_too_large"]);
/** Frames the renderer buffers; a full buffer reattaches after the cursor. */
const MAX_BUFFERED_FRAMES = 256;

/**
 * Offers one validated frame; a terminal frame ends the stream, a relay
 * that closes first fails it as offline, and an invalid frame fails it.
 */
export const attachRelayToQueue = (
  queue: FrameQueue,
  messageId: string,
  event: ObservationRelayEvent,
): void => {
  const fail = (error: CockpitError) => {
    Queue.failCauseUnsafe(queue, Cause.fail(error));
  };
  if (event.kind === "closed") {
    fail(
      REPEATING_CLOSES.has(event.reason)
        ? attachError("invalid", "The attach relay refused a frame.")
        : attachError("offline", "The attach relay closed."),
    );
    return;
  }
  try {
    const frame = decodeFrame(event.text, messageId);
    if (!Queue.offerUnsafe(queue, frame))
      fail(attachError("offline", "The renderer fell behind."));
    else if (frame.terminal) Queue.endUnsafe(queue);
  } catch {
    fail(attachError("invalid", "The attach frame is invalid."));
  }
};

/** Maps a refused `session_attach` call by the bridge's typed reason. */
const refused = (error: unknown) => {
  const reason =
    error !== null && typeof error === "object"
      ? Reflect.get(error, "reason")
      : undefined;
  if (reason === "request_denied" || reason === "credential_invalid")
    return attachError("denied", "The Desktop bridge refused the attach.");
  if (reason === "platform_unsupported")
    return attachError("unavailable", "This Desktop cannot attach.");
  return attachError("offline", "The attach relay could not start.");
};

const attachOnce = (
  bridge: Invoke,
  queue: FrameQueue,
  request: SessionAttachRequest,
) =>
  Effect.flatMap(nextCompactId("attach"), (attachId) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        catch: refused,
        try: () => {
          const frames = new Channel<ObservationRelayEvent>((event) => {
            attachRelayToQueue(queue, attachId, event);
          });
          return bridge("session_attach", {
            attachId,
            frames,
            subscribe: attachSubscribe(attachId, request),
          });
        },
      }),
      () =>
        Effect.ignore(
          Effect.tryPromise(() => bridge("session_detach", { attachId })),
        ),
    ),
  );

/** `session.attach` over the native relay; interruption detaches. */
export const makeDesktopSessionAttach =
  (bridge: Invoke): SessionAttach =>
  (request) =>
    Stream.callback<SessionAttachFrame, CockpitError>(
      (queue) => attachOnce(bridge, queue, request),
      { bufferSize: MAX_BUFFERED_FRAMES },
    );
