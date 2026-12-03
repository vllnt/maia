import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  type SessionAttachFrame,
} from "@maiaos/protocol";
import type * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { MaiaClientError } from "../request/index.js";
import {
  decodeSubscriptionFrame,
  RESNAPSHOT,
  type ResumeStep,
  resumeStream,
} from "../stream/effect.js";
import type { StreamRelay } from "../stream/index.js";

import { sessionAttachFrameReader } from "./attach-frame.js";
import type {
  SessionStreamCursor,
  SessionWatchItem,
  SessionWatchSubscribe,
} from "./item.js";

export {
  sessionAttachFrameReader,
  skippedSessionItems,
} from "./attach-frame.js";

/** The `session.attach` subscription of one Session; the relay adds the credential. */
export const sessionWatchSubscribe = (
  sessionId: string,
  messageId: string,
  after: SessionStreamCursor | undefined,
): SessionWatchSubscribe => ({
  kind: "subscribe",
  messageId,
  operationId: "session.attach",
  parameters: { ...(after === undefined ? {} : { after }), sessionId },
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
});

/**
 * The cursor moves to the last record of each batch. A snapshot replaces
 * the client's copy; `resync` is terminal, so the stream reattaches after
 * the cursor, as its recovery says.
 */
const step = (frame: SessionAttachFrame): ResumeStep<SessionStreamCursor> => {
  if (frame.kind === "error") return { error: frame.data.error, kind: "error" };
  if (frame.kind === "attached" && frame.data.mode === "snapshot")
    return { kind: "resnapshot" };
  const last = frame.kind === "records" ? frame.data.records.at(-1) : undefined;
  return last === undefined
    ? { kind: "frame" }
    : {
        cursor: { epoch: last.epoch, sequence: last.sequence },
        kind: "frame",
      };
};

const itemOf = (
  frame: SessionAttachFrame | typeof RESNAPSHOT,
): readonly SessionWatchItem[] => {
  if (frame.kind === RESNAPSHOT.kind) return [{ kind: "resync" }];
  if (frame.kind === "records") return [{ ...frame.data, kind: "records" }];
  if (frame.kind === "synchronized")
    return [{ ...frame.data, kind: "synchronized" }];
  return [];
};

/**
 * One Session's transcript items over a platform relay. The registry's
 * `session.attach` schema checks every frame, less the items of a kind this
 * SDK does not know, which the reader skips; after a lost relay or the
 * Node's `resync` the stream reattaches after the last record it handed on,
 * so the Node replays the records that came later and no others. When the
 * Node answers with a snapshot instead (first attach, a new epoch or a cursor
 * past the replay bounds) the stream yields `resync` before the snapshot's
 * records.
 */
export const watchSessionStream = (
  relay: StreamRelay<SessionWatchSubscribe>,
  options: {
    readonly after?: SessionStreamCursor;
    readonly nextId: (prefix: "request") => Effect.Effect<string>;
    readonly sessionId: string;
  },
): Stream.Stream<SessionWatchItem, MaiaClientError> =>
  resumeStream({
    ...(options.after === undefined ? {} : { after: options.after }),
    decode: (text, messageId) =>
      decodeSubscriptionFrame(sessionAttachFrameReader, text, messageId),
    nextId: options.nextId,
    relay,
    step,
    subscribe: (messageId, cursor) =>
      sessionWatchSubscribe(options.sessionId, messageId, cursor),
    terminal: (frame) => frame.terminal,
  }).pipe(Stream.map(itemOf), Stream.flattenIterable);
