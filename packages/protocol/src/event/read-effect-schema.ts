import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";

import {
  eventCursorEffectSchema,
  eventCursorSequenceEffectSchema,
  eventEnvelopeEffectSchema,
  eventIdEffectSchema,
  eventKindEffectSchema,
  eventSequenceEffectSchema,
} from "./envelope-effect-schema.js";
import { MAX_EVENTS_READ_KINDS, MAX_EVENTS_READ_LIMIT } from "./format.js";

/** Where to start: a cursor, an event ID or a sequence. Absent means the oldest event kept. */
const eventsSinceEffectSchema = Schema.Union([
  eventCursorEffectSchema,
  eventIdEffectSchema,
  eventSequenceEffectSchema,
]);

export const eventsReadParametersEffectSchema = Schema.Struct({
  kinds: Schema.optional(
    Schema.Array(eventKindEffectSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_EVENTS_READ_KINDS),
    ),
  ),
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_EVENTS_READ_LIMIT, minimum: 1 }),
    ),
  ),
  since: Schema.optional(eventsSinceEffectSchema),
  subject: Schema.optional(Schema.Struct({ id, type: id })),
});

const position = {
  head: eventCursorSequenceEffectSchema,
  method: Schema.Literal("events.read"),
  oldest: eventCursorSequenceEffectSchema,
};

/**
 * One page of events after the cursor, in order. `next` resumes after the
 * last event returned, or after the last one examined when a filter matched
 * nothing.
 */
export const eventsReadPageEffectSchema = Schema.Struct({
  ...position,
  events: Schema.Array(eventEnvelopeEffectSchema),
  next: eventCursorEffectSchema,
  status: Schema.Literal("ok"),
});

/**
 * The cursor no longer fits the journal (retention ran, the journal was
 * restored, the position is ahead of the journal, or the cursor expired).
 * `next` is a cursor placed before `oldest`: resuming from it skips no event that
 * remains.
 */
export const eventsReadResetEffectSchema = Schema.Struct({
  ...position,
  next: eventCursorEffectSchema,
  reason: Schema.Literals([
    "cursor_expired",
    "epoch_changed",
    "position_ahead",
    "position_pruned",
  ]),
  status: Schema.Literal("cursor_reset_required"),
});

/** The cursor is not one this Node issued for this filter. */
export const eventsReadInvalidCursorEffectSchema = Schema.Struct({
  method: Schema.Literal("events.read"),
  status: Schema.Literal("invalid_cursor"),
});

export const eventsReadResultEffectSchema = Schema.Union([
  eventsReadPageEffectSchema,
  eventsReadResetEffectSchema,
  eventsReadInvalidCursorEffectSchema,
]);

export const eventsRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("events.read"),
  parameters: eventsReadParametersEffectSchema,
});
