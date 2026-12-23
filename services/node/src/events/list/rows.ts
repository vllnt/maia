import { Schema } from "effect";

export const MAX_EVENT_PAGE_SIZE = 100;

export const identifierSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);

export type PersistedEvent = {
  readonly aggregateId: string;
  readonly aggregateSequence: string;
  readonly aggregateType: string;
  /** Undefined for an event no command caused. */
  readonly commandId?: string;
  readonly cursor: string;
  readonly eventType: string;
  readonly payloadJson: string;
  readonly recordedAt: string;
};

export type EventJournalSnapshot = {
  readonly aggregates: readonly {
    readonly aggregateId: string;
    readonly aggregateType: string;
    readonly revision: string;
  }[];
  readonly eventCursor: string;
  readonly oldestAvailableEventCursor: string;
};

export type AggregateEventPageInput = {
  readonly afterAggregateSequence: string;
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly limit: number;
};

const revisionRowSchema = Schema.Struct({ revision: Schema.BigInt });

export const decodeRevisionRow = Schema.decodeUnknownSync(revisionRowSchema);

const eventHeadRowSchema = Schema.Struct({
  eventCursor: Schema.BigInt,
  oldestAvailableEventCursor: Schema.NullOr(Schema.BigInt),
});

const decodeEventHeadRow = Schema.decodeUnknownSync(eventHeadRowSchema);

/**
 * The bounds of a row. An empty journal's oldest is the head plus one, worked
 * out here because SQLite turns an integer sum past 2^63 - 1 into a REAL.
 */
export const boundsOf = (row: Record<string, unknown> | undefined) => {
  const bounds = decodeEventHeadRow({
    eventCursor: row?.headEventCursor ?? row?.eventCursor,
    oldestAvailableEventCursor: row?.oldestAvailableEventCursor,
  });
  return {
    head: bounds.eventCursor,
    oldest: bounds.oldestAvailableEventCursor ?? bounds.eventCursor + 1n,
  };
};

export const eventRowSchema = Schema.Struct({
  aggregateId: Schema.String,
  aggregateSequence: Schema.BigInt,
  aggregateType: Schema.String,
  commandId: Schema.NullOr(Schema.String),
  cursor: Schema.BigInt,
  eventType: Schema.String,
  payloadJson: Schema.String,
  recordedAt: Schema.String,
});

export const decodeEventRow = Schema.decodeUnknownSync(eventRowSchema);

export const aggregateIdentitySchema = Schema.Struct({
  aggregateId: identifierSchema,
  aggregateType: identifierSchema,
});

export const decodeAggregateIdentity = Schema.decodeUnknownSync(
  aggregateIdentitySchema,
);

const aggregateOldestSchema = Schema.Struct({
  oldest: Schema.NullOr(Schema.BigInt),
  revision: Schema.NullOr(Schema.BigInt),
});

export const decodeAggregateOldest = Schema.decodeUnknownSync(
  aggregateOldestSchema,
);
