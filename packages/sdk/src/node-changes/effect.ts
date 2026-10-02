import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_SCHEMA_VERSION,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
} from "@maiaos/protocol";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { MaiaClientError } from "../request/index.js";
import { RESNAPSHOT, type ResumeStep, resumeStream } from "../stream/effect.js";
import type { StreamRelay } from "../stream/index.js";

import {
  type NodeChange,
  type NodeChangesSubscribe,
  reduceNodeChanges,
} from "./node-changes.js";

const utf8 = new TextEncoder();
const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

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

/** A bounded frame of this subscription; none for an invalid or foreign one. */
const decodeFrame = (
  text: string,
  messageId: string,
): Option.Option<NodeApiObservationFrame> => {
  if (utf8.encode(text).byteLength > MAX_NODE_API_OBSERVATION_FRAME_BYTES)
    return Option.none();
  return Option.flatMap(decodeJson(text), (json) => {
    const frame = nodeApiObservationFrameSchema.safeParse(json);
    return frame.success && frame.data.correlationId === messageId
      ? Option.some(frame.data)
      : Option.none();
  });
};

/** A revoked policy or a changed principal ends the watch; the caller authenticates again. */
const REVOKED: ReadonlySet<string> = new Set([
  "policy_revoked",
  "principal_changed",
]);

const step = (frame: NodeApiObservationFrame): ResumeStep => {
  if (frame.kind === "reset" && REVOKED.has(frame.data.reason))
    return {
      error: {
        code: frame.data.reason,
        message: "The Maia Node observation access changed.",
        retryable: false,
      },
      kind: "error",
    };
  if (frame.kind === "gap" || frame.kind === "reset")
    return { kind: "resnapshot" };
  if (frame.kind === "error") return { error: frame.data.error, kind: "error" };
  return { cursor: frame.checkpoint.cursor, kind: "frame" };
};

/**
 * Change signals of one Node instance over a platform relay, resumed from
 * the last cursor across relay losses; a gap or reset yields a `resync`.
 */
export const watchNodeChangesStream = (
  relay: StreamRelay<NodeChangesSubscribe>,
  options: {
    readonly instanceId: string;
    readonly nextId: (prefix: "request") => Effect.Effect<string>;
  },
): Stream.Stream<NodeChange, MaiaClientError> =>
  resumeStream({
    decode: decodeFrame,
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
