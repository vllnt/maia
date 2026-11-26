import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  NODE_API_SCHEMA_VERSION,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
} from "@maiaos/protocol";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { MaiaClientError } from "../request/index.js";
import { watchSessionStream } from "../session-watch/effect.js";
import type {
  SessionStreamCursor,
  SessionWatchItem,
  SessionWatchSubscribe,
} from "../session-watch/index.js";
import {
  decodeSubscriptionFrame,
  RESNAPSHOT,
  type ResumeStep,
  resumeStream,
} from "../stream/effect.js";
import type { StreamRelay } from "../stream/index.js";

import {
  type NodeChange,
  type NodeChangesSubscribe,
  reduceNodeChanges,
} from "./change.js";

/** The `observe.events` subscription of one Node instance; the relay adds the credential. */
export const nodeChangesSubscribe = (
  instanceId: string,
  messageId: string,
  afterCursor: string | undefined,
): NodeChangesSubscribe => ({
  kind: "subscribe",
  messageId,
  operationId: "observe.events",
  parameters: {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    maxBatchRecords: MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
    scopes: [{ instanceId, kind: "node" }],
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
});

const ACCESS_CHANGED = "The Maia Node observation access changed.";

/**
 * The resets that end the watch, each with its message. A revoked policy or a
 * changed principal: the caller authenticates again. `epoch_changed`: the Node
 * restarted and answers every request for the old instance with this reset, so
 * the caller reads the new instance and watches that one.
 */
const ENDING_RESETS: ReadonlyMap<string, string> = new Map([
  ["epoch_changed", "The Maia Node restarted with a new instance."],
  ["policy_revoked", ACCESS_CHANGED],
  ["principal_changed", ACCESS_CHANGED],
]);

const step = (frame: NodeApiObservationFrame): ResumeStep => {
  if (frame.kind === "reset") {
    const message = ENDING_RESETS.get(frame.data.reason);
    if (message !== undefined)
      return {
        error: { code: frame.data.reason, message, retryable: false },
        kind: "error",
      };
  }
  if (frame.kind === "gap" || frame.kind === "reset")
    return { kind: "resnapshot" };
  if (frame.kind === "error") return { error: frame.data.error, kind: "error" };
  return { cursor: frame.checkpoint.cursor, kind: "frame" };
};

/**
 * Change signals of one Node instance over a platform relay, resumed from
 * the last cursor across relay losses; a gap or a cursor, policy or scope
 * reset yields a `resync`. A reset that no resubscription can survive fails
 * the stream (see `ENDING_RESETS`).
 */
export const watchNodeChangesStream = (
  relay: StreamRelay<NodeChangesSubscribe>,
  options: {
    readonly instanceId: string;
    readonly nextId: (prefix: "request") => Effect.Effect<string>;
  },
): Stream.Stream<NodeChange, MaiaClientError> =>
  resumeStream({
    decode: (text, messageId) =>
      decodeSubscriptionFrame(nodeApiObservationFrameSchema, text, messageId),
    nextId: options.nextId,
    relay,
    step,
    subscribe: (messageId, cursor) =>
      nodeChangesSubscribe(options.instanceId, messageId, cursor),
    terminal: (frame) => frame.terminal,
  }).pipe(
    Stream.map((frame) =>
      frame.kind === RESNAPSHOT.kind
        ? [{ kind: "resync" as const }]
        : Option.toArray(Option.fromNullishOr(reduceNodeChanges(frame))),
    ),
    Stream.flattenIterable,
  );

/**
 * The live sources of one Node a client codes against: change signals of
 * the Node (lists, Inbox, health) and one Session's transcript items. Each
 * platform implements it over its own relay (the browser over the panel's
 * observation socket); the SDK validates every frame and resumes from the
 * last cursor the same way on each.
 */
export type NodeChangeSource = {
  readonly watchNodeChanges: (
    instanceId: string,
  ) => Stream.Stream<NodeChange, MaiaClientError>;
  readonly watchSession: (
    sessionId: string,
    after?: SessionStreamCursor,
  ) => Stream.Stream<SessionWatchItem, MaiaClientError>;
};

/** The platform relays a `NodeChangeSource` runs on, one per stream operation. */
export type NodeChangeRelays = {
  readonly changes: StreamRelay<NodeChangesSubscribe>;
  readonly session: StreamRelay<SessionWatchSubscribe>;
};

/** A `NodeChangeSource` over a platform's relays; `nextId` names each subscription. */
export const makeNodeChangeSource = (
  relays: NodeChangeRelays,
  nextId: (prefix: "request") => Effect.Effect<string>,
): NodeChangeSource => ({
  watchNodeChanges: (instanceId) =>
    watchNodeChangesStream(relays.changes, { instanceId, nextId }),
  watchSession: (sessionId, after) =>
    watchSessionStream(relays.session, {
      ...(after === undefined ? {} : { after }),
      nextId,
      sessionId,
    }),
});
