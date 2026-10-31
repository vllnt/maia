import * as Schema from "effect/Schema";

import {
  protocolErrorEffectSchema,
  protocolIdentifierEffectSchema as id,
  protocolVersionEffectSchema,
} from "../envelope/effect-schema.js";
import {
  eventCursorEffectSchema,
  eventCursorSequenceEffectSchema,
  eventEnvelopeEffectSchema,
  eventsReadParametersEffectSchema,
  eventsReadResetEffectSchema,
} from "../event/effect-schema.js";
import { MAX_EVENTS_READ_LIMIT } from "../event/index.js";
import { nodeApiAuthenticationEffectSchema } from "../local-node/effect-schema.js";
import { NODE_API_SCHEMA_VERSION } from "../local-node/index.js";

/** The first message of an `events.watch` stream: the filter and start of `events.read`; `limit` sizes each page. */
export const eventsWatchSubscribeEffectSchema = Schema.Struct({
  authentication: nodeApiAuthenticationEffectSchema,
  kind: Schema.Literal("subscribe"),
  messageId: id,
  operationId: Schema.Literal("events.watch"),
  parameters: eventsReadParametersEffectSchema,
  protocolVersion: protocolVersionEffectSchema,
  schemaVersion: Schema.Literal(NODE_API_SCHEMA_VERSION),
});

const frameFields = {
  correlationId: id,
  operationId: Schema.Literal("events.watch"),
  protocolVersion: protocolVersionEffectSchema,
  schemaVersion: Schema.Literal(NODE_API_SCHEMA_VERSION),
  streamId: id,
};

const journalPosition = {
  head: eventCursorSequenceEffectSchema,
  oldest: eventCursorSequenceEffectSchema,
};

/** Sent first: where the journal stands. Events after the start follow. */
const snapshotFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct(journalPosition),
  kind: Schema.Literal("snapshot"),
  terminal: Schema.Literal(false),
});
/** One page of events, in order; `next` resumes after the last one. */
const eventFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({
    events: Schema.Array(eventEnvelopeEffectSchema).check(
      Schema.isBetweenLength(1, MAX_EVENTS_READ_LIMIT),
    ),
    next: eventCursorEffectSchema,
  }),
  kind: Schema.Literal("event"),
  terminal: Schema.Literal(false),
});
/** Sent after silence: the watcher has caught up and `next` is its cursor. */
const heartbeatFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({ ...journalPosition, next: eventCursorEffectSchema }),
  kind: Schema.Literal("heartbeat"),
  terminal: Schema.Literal(false),
});
/**
 * Retention outran the watcher while it watched: events after its cursor were
 * pruned. `next` is the cursor before the oldest event kept; resume from it to
 * continue. Nothing remains of the events between.
 */
const gapFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({
    next: eventCursorEffectSchema,
    reason: Schema.Literal("pruned"),
  }),
  kind: Schema.Literal("gap"),
  terminal: Schema.Literal(true),
});
/** The cursor does not fit the journal at subscription (or the journal changed); restart from `next`, before the oldest event. */
const resetFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({
    next: eventCursorEffectSchema,
    reason: eventsReadResetEffectSchema.fields.reason,
  }),
  kind: Schema.Literal("reset"),
  terminal: Schema.Literal(true),
});
const errorFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({ error: protocolErrorEffectSchema }),
  kind: Schema.Literal("error"),
  terminal: Schema.Literal(true),
});

export const eventsWatchFrameEffectSchema = Schema.Union([
  snapshotFrame,
  eventFrame,
  heartbeatFrame,
  gapFrame,
  resetFrame,
  errorFrame,
]);
