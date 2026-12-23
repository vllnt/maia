import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import {
  boundsOf,
  type eventRowSchema,
  MAX_EVENT_PAGE_SIZE,
  type PersistedEvent,
} from "./rows.js";

export const validateEventPage = (input: {
  readonly afterCursor: string;
  readonly limit: number;
}): void => {
  const validCursor = /^(?:0|[1-9]\d*)$/u.test(input.afterCursor);
  const validLimit =
    Number.isSafeInteger(input.limit) &&
    input.limit >= 1 &&
    input.limit <= MAX_EVENT_PAGE_SIZE;
  if (!validCursor || !validLimit) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The event cursor or page limit is invalid.",
    );
  }
};

export const toPersistedEvent = (
  row: typeof eventRowSchema.Type,
): PersistedEvent => ({
  aggregateId: row.aggregateId,
  aggregateSequence: row.aggregateSequence.toString(),
  aggregateType: row.aggregateType,
  commandId: row.commandId ?? undefined,
  cursor: row.cursor.toString(),
  eventType: row.eventType,
  payloadJson: row.payloadJson,
  recordedAt: row.recordedAt,
});

export const validateObservationPageBounds = (
  afterCursor: string,
  row: Record<string, unknown> | undefined,
): void => {
  const bounds = boundsOf(row);
  const cursor = BigInt(afterCursor);
  if (cursor > bounds.head || cursor + 1n < bounds.oldest) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The retained observation journal no longer covers the cursor; resubscribe without a cursor.",
      true,
    );
  }
};

/**
 * One journal event of a kind, with the subject it happened to and the Session
 * its payload names. The payload Session is an empty string when the payload
 * names none, so an approval or interaction event still shows which Session it
 * concerns.
 */
export type KindEvent = {
  readonly eventId: string;
  readonly payloadSessionId: string;
  readonly recordedAt: string;
  readonly subjectId: string;
};

export const decodeKindEvent = Schema.decodeUnknownSync(
  Schema.Struct({
    eventId: Schema.String,
    payloadSessionId: Schema.String,
    recordedAt: Schema.String,
    subjectId: Schema.String,
  }),
);
