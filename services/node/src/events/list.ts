import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  type NodeApiObservationRecord,
  nodeApiObservationRecordSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

const MAX_EVENT_PAGE_SIZE = 100;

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

type AggregateEventPageInput = {
  readonly afterAggregateSequence: string;
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly limit: number;
};

const revisionRowSchema = Schema.Struct({ revision: Schema.BigInt });
const decodeRevisionRow = Schema.decodeUnknownSync(revisionRowSchema);

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const eventHeadRowSchema = Schema.Struct({
  eventCursor: Schema.BigInt,
  oldestAvailableEventCursor: Schema.NullOr(Schema.BigInt),
});
const decodeEventHeadRow = Schema.decodeUnknownSync(eventHeadRowSchema);

/**
 * The bounds of a row. An empty journal's oldest is the head plus one, worked
 * out here because SQLite turns an integer sum past 2^63 - 1 into a REAL.
 */
const boundsOf = (row: Record<string, unknown> | undefined) => {
  const bounds = decodeEventHeadRow({
    eventCursor: row?.headEventCursor ?? row?.eventCursor,
    oldestAvailableEventCursor: row?.oldestAvailableEventCursor,
  });
  return {
    head: bounds.eventCursor,
    oldest: bounds.oldestAvailableEventCursor ?? bounds.eventCursor + 1n,
  };
};
const eventRowSchema = Schema.Struct({
  aggregateId: Schema.String,
  aggregateSequence: Schema.BigInt,
  aggregateType: Schema.String,
  commandId: Schema.NullOr(Schema.String),
  cursor: Schema.BigInt,
  eventType: Schema.String,
  payloadJson: Schema.String,
  recordedAt: Schema.String,
});
const decodeEventRow = Schema.decodeUnknownSync(eventRowSchema);
const aggregateIdentitySchema = Schema.Struct({
  aggregateId: identifierSchema,
  aggregateType: identifierSchema,
});
export const decodeAggregateIdentity = Schema.decodeUnknownSync(
  aggregateIdentitySchema,
);

const validateEventPage = (input: {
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

const toPersistedEvent = (row: typeof eventRowSchema.Type): PersistedEvent => ({
  aggregateId: row.aggregateId,
  aggregateSequence: row.aggregateSequence.toString(),
  aggregateType: row.aggregateType,
  commandId: row.commandId ?? undefined,
  cursor: row.cursor.toString(),
  eventType: row.eventType,
  payloadJson: row.payloadJson,
  recordedAt: row.recordedAt,
});

/**
 * The journal's bounds. The head is the newest sequence ever issued, so a
 * prune leaves it alone. The oldest is the first retained sequence, or the
 * head plus one when no row remains (see `boundsOf`): a journal that never
 * held an event is (0, 1) and a fully pruned one is (N, N + 1).
 */
const headSql = `COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'domain_events'), 0)`;
const oldestSql = `(SELECT MIN(global_sequence) FROM domain_events)`;

const observationPageStatement = (database: DatabaseSync): StatementSync =>
  statementWithBigInts(
    database,
    `SELECT page.*,
       ${headSql} AS headEventCursor,
       ${oldestSql} AS oldestAvailableEventCursor
     FROM (SELECT 1) AS anchor LEFT JOIN (
       SELECT CAST(global_sequence AS TEXT) AS eventCursor,
         aggregate_type AS aggregateType, aggregate_id AS aggregateId,
         CAST(aggregate_sequence AS TEXT) AS aggregateRevision,
         event_type AS eventType, recorded_at AS recordedAt,
         'maia.node-observation/v1' AS schemaVersion
       FROM domain_events WHERE global_sequence > ?
       ORDER BY global_sequence LIMIT ?
     ) AS page ON 1
     ORDER BY CAST(page.eventCursor AS INTEGER)`,
  );

const validateObservationPageBounds = (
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

export const listObservationRecords = (
  database: DatabaseSync,
  input: { readonly afterCursor: string; readonly limit: number },
): readonly NodeApiObservationRecord[] => {
  validateEventPage(input);
  if (input.limit > MAX_NODE_API_OBSERVATION_BATCH_RECORDS) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The observation page limit is invalid.",
    );
  }
  // One statement fences the bounded page and its extrema at the same SQLite view.
  // The left join retains bounds even when there are no later records.
  const rows = observationPageStatement(database).all(
    BigInt(input.afterCursor),
    input.limit,
  );
  validateObservationPageBounds(input.afterCursor, rows[0]);
  return rows.flatMap(
    ({
      headEventCursor: _head,
      oldestAvailableEventCursor: _oldest,
      ...row
    }) =>
      row.eventCursor === null
        ? []
        : [nodeApiObservationRecordSchema.parse(row)],
  );
};

const aggregateEventStatement = (database: DatabaseSync): StatementSync =>
  statementWithBigInts(
    database,
    `SELECT global_sequence AS cursor, aggregate_type AS aggregateType,
      aggregate_id AS aggregateId, aggregate_sequence AS aggregateSequence,
      event_type AS eventType, payload_json AS payloadJson,
      recorded_at AS recordedAt, command_id AS commandId
     FROM domain_events
     WHERE aggregate_type = ? AND aggregate_id = ? AND aggregate_sequence > ?
     ORDER BY aggregate_sequence LIMIT ?`,
  );

export const listAggregateEvents = (
  database: DatabaseSync,
  input: AggregateEventPageInput,
): readonly PersistedEvent[] => {
  validateEventPage({
    afterCursor: input.afterAggregateSequence,
    limit: input.limit,
  });
  const parsedIdentity = decodeAggregateIdentity({
    aggregateId: input.aggregateId,
    aggregateType: input.aggregateType,
  });
  return aggregateEventStatement(database)
    .all(
      parsedIdentity.aggregateType,
      parsedIdentity.aggregateId,
      BigInt(input.afterAggregateSequence),
      input.limit,
    )
    .map((row) => toPersistedEvent(decodeEventRow(row)));
};

/** The latest retained event of one kind for an identity, by journal order. */
export const readLatestAggregateEvent = (
  database: DatabaseSync,
  input: {
    readonly aggregateId: string;
    readonly aggregateType: string;
    readonly eventType: string;
    readonly tailLimit?: number;
  },
): PersistedEvent | undefined => {
  const { aggregateId, aggregateType } = decodeAggregateIdentity(input);
  const tail = input.tailLimit;
  const from =
    tail === undefined
      ? "domain_events WHERE aggregate_type = ? AND aggregate_id = ? AND event_type = ? ORDER BY aggregate_sequence DESC LIMIT 1"
      : "(SELECT * FROM domain_events WHERE aggregate_type = ? AND aggregate_id = ? ORDER BY aggregate_sequence DESC LIMIT ?) WHERE event_type = ? ORDER BY aggregate_sequence DESC LIMIT 1";
  const st = statementWithBigInts(
    database,
    `SELECT global_sequence AS cursor, aggregate_type AS aggregateType, aggregate_id AS aggregateId, aggregate_sequence AS aggregateSequence, event_type AS eventType, payload_json AS payloadJson, recorded_at AS recordedAt, command_id AS commandId FROM ${from}`,
  );
  const row =
    tail === undefined
      ? st.get(aggregateType, aggregateId, input.eventType)
      : st.get(aggregateType, aggregateId, tail, input.eventType);
  return row === undefined ? undefined : toPersistedEvent(decodeEventRow(row));
};

const aggregateOldestSchema = Schema.Struct({
  oldest: Schema.NullOr(Schema.BigInt),
  revision: Schema.NullOr(Schema.BigInt),
});
const decodeAggregateOldest = Schema.decodeUnknownSync(aggregateOldestSchema);

const aggregateOldestStatement = (database: DatabaseSync): StatementSync =>
  statementWithBigInts(
    database,
    `SELECT
       (SELECT MIN(aggregate_sequence) FROM domain_events
         WHERE aggregate_type = ?1 AND aggregate_id = ?2) AS oldest,
       (SELECT revision FROM aggregate_revisions
         WHERE aggregate_type = ?1 AND aggregate_id = ?2) AS revision`,
  );

/**
 * The oldest retained sequence of an identity when a prune left a hole after
 * the caller's cursor, else undefined. A fully pruned identity's oldest is its
 * durable revision plus one (rule I5, worked out here because SQLite turns a
 * sum past 2^63 - 1 into a REAL).
 */
const findAggregateHole = (
  database: DatabaseSync,
  input: Omit<AggregateEventPageInput, "limit">,
): string | undefined => {
  const identity = decodeAggregateIdentity({
    aggregateId: input.aggregateId,
    aggregateType: input.aggregateType,
  });
  const row = decodeAggregateOldest(
    aggregateOldestStatement(database).get(
      identity.aggregateType,
      identity.aggregateId,
    ),
  );
  const oldest = row.oldest ?? (row.revision ?? 0n) + 1n;
  return BigInt(input.afterAggregateSequence) + 1n < oldest
    ? oldest.toString()
    : undefined;
};

/**
 * A page of an identity's events with the hole marker, read back to back on
 * the one synchronous connection, so both see the same journal. The marker is
 * read after the rows, and that order is load-bearing: a prune between the two
 * reads moves the marker forward at most. If the pruner ever moves to another
 * connection, both reads need one read transaction. A caller reads the head
 * first and the head never shrinks, so an append never leaves the cursor ahead
 * of it.
 */
export const listAggregateEventsPage = (
  database: DatabaseSync,
  input: AggregateEventPageInput,
): { readonly oldest?: string; readonly rows: readonly PersistedEvent[] } => {
  const rows = listAggregateEvents(database, input);
  const oldest = findAggregateHole(database, input);
  return oldest === undefined ? { rows } : { oldest, rows };
};

// Revisions and bounds must share one SQLite view, including across external
// writer commits. The anchor retains bounds for an empty identity list without
// opening or closing a caller-owned transaction.
const eventJournalSnapshotStatement = (database: DatabaseSync): StatementSync =>
  statementWithBigInts(
    database,
    `WITH requested AS (
       SELECT json_extract(value, '$.aggregateType') AS aggregateType,
         json_extract(value, '$.aggregateId') AS aggregateId, key AS ordinal
       FROM json_each(?)
     )
     SELECT requested.aggregateType, requested.aggregateId,
       COALESCE(revisions.revision, 0) AS revision,
       ${headSql} AS eventCursor,
       ${oldestSql} AS oldestAvailableEventCursor
     FROM (SELECT 1) AS anchor LEFT JOIN requested ON 1
     LEFT JOIN aggregate_revisions AS revisions
       ON revisions.aggregate_type = requested.aggregateType
       AND revisions.aggregate_id = requested.aggregateId
     ORDER BY requested.ordinal`,
  );

export const readEventJournalSnapshot = (
  database: DatabaseSync,
  identities: readonly (typeof aggregateIdentitySchema.Type)[],
): EventJournalSnapshot => {
  const requested = identities.map((identity) =>
    decodeAggregateIdentity(identity),
  );
  const rows = eventJournalSnapshotStatement(database).all(
    JSON.stringify(requested),
  );
  const bounds = boundsOf(rows[0]);
  return {
    aggregates: rows.flatMap((aggregate) =>
      aggregate.aggregateId === null
        ? []
        : [
            {
              ...decodeAggregateIdentity(aggregate),
              revision: decodeRevisionRow(aggregate).revision.toString(),
            },
          ],
    ),
    eventCursor: bounds.head.toString(),
    oldestAvailableEventCursor: bounds.oldest.toString(),
  };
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

const decodeKindEvent = Schema.decodeUnknownSync(
  Schema.Struct({
    eventId: Schema.String,
    payloadSessionId: Schema.String,
    recordedAt: Schema.String,
    subjectId: Schema.String,
  }),
);

/**
 * The events of `kind` the journal holds after position `after`, up to and
 * including position `upTo`, newest first. A consumer that keeps its own
 * position reads each event once by moving `after` to `upTo` afterwards.
 */
export const listKindEventsBetween = (
  database: DatabaseSync,
  range: {
    readonly after: bigint;
    readonly kind: string;
    readonly upTo: bigint;
  },
): readonly KindEvent[] =>
  database
    .prepare(
      `SELECT event_id AS eventId, recorded_at AS recordedAt,
         aggregate_id AS subjectId,
         CASE WHEN json_type(payload_json, '$.sessionId') = 'text'
           THEN json_extract(payload_json, '$.sessionId') ELSE '' END
           AS payloadSessionId
       FROM domain_events
       WHERE event_type = ? AND global_sequence > ? AND global_sequence <= ?
       ORDER BY global_sequence DESC`,
    )
    .all(range.kind, range.after, range.upTo)
    .map((row) => decodeKindEvent(row));
