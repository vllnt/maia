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
  eventCursor: Schema.NullOr(Schema.BigInt),
  oldestAvailableEventCursor: Schema.NullOr(Schema.BigInt),
});
const decodeEventHeadRow = Schema.decodeUnknownSync(eventHeadRowSchema);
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

const observationPageStatement = (database: DatabaseSync): StatementSync =>
  statementWithBigInts(
    database,
    `SELECT page.*,
       (SELECT MAX(global_sequence) FROM domain_events) AS headEventCursor,
       (SELECT MIN(global_sequence) FROM domain_events) AS oldestAvailableEventCursor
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
  const bounds = decodeEventHeadRow({
    eventCursor: row?.headEventCursor,
    oldestAvailableEventCursor: row?.oldestAvailableEventCursor,
  });
  const cursor = BigInt(afterCursor);
  if (
    cursor > (bounds.eventCursor ?? 0n) ||
    cursor + 1n < (bounds.oldestAvailableEventCursor ?? 0n)
  ) {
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
       (SELECT MAX(global_sequence) FROM domain_events) AS eventCursor,
       (SELECT MIN(global_sequence) FROM domain_events) AS oldestAvailableEventCursor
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
  const row = decodeEventHeadRow(rows[0]);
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
    eventCursor: (row.eventCursor ?? 0n).toString(),
    oldestAvailableEventCursor: (
      row.oldestAvailableEventCursor ?? 0n
    ).toString(),
  };
};
