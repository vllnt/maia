import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_STREAM_SCHEMA_VERSION,
  type SessionStreamRecord,
  sessionStreamRecordSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const recordRowSchema = Schema.Struct({ recordJson: Schema.String });
const decodeRecordRows = Schema.decodeUnknownSync(
  Schema.Array(recordRowSchema),
);
const countRowSchema = Schema.Struct({
  bytes: Schema.NullOr(Schema.Number),
  records: Schema.Number,
});
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);
const headRowSchema = Schema.Struct({ head: Schema.NullOr(Schema.Number) });
const decodeHeadRow = Schema.decodeUnknownSync(headRowSchema);
const danglingRowSchema = Schema.Struct({ recordJson: Schema.String });
const decodeDanglingRows = Schema.decodeUnknownSync(
  Schema.Array(danglingRowSchema),
);

/** Stored rows were valid when written; a row that no longer decodes fails closed. */
const decodeStoredRecord = (json: string): SessionStreamRecord =>
  sessionStreamRecordSchema.parse(decodeJson(json));

const recordsFromRows = (rows: unknown): SessionStreamRecord[] =>
  decodeRecordRows(rows).map((row) => decodeStoredRecord(row.recordJson));

const insertRecord = (database: DatabaseSync, record: SessionStreamRecord) => {
  database
    .prepare(
      `INSERT INTO session_stream_records(
        session_id, sequence, record_type, turn_id, item_id, epoch,
        record_json, recorded_at
      ) VALUES (?, ?, ?, ?, NULLIF(?, ''), ?, ?, ?)`,
    )
    .run(
      record.sessionId,
      record.sequence,
      record.type,
      record.turnId,
      "itemId" in record ? record.itemId : "",
      record.epoch,
      JSON.stringify(record),
      record.recordedAt,
    );
};

/** Commits durable records of any Sessions in one transaction, or none of them. */
export const appendSessionStreamRecords = (
  database: DatabaseSync,
  records: readonly SessionStreamRecord[],
): number => {
  const durable = records.filter((record) => record.type !== "item.delta");
  if (durable.length === 0) return 0;
  database.exec("BEGIN IMMEDIATE");
  try {
    durable.forEach((record) => {
      insertRecord(database, record);
    });
    database.exec("COMMIT");
    return durable.length;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

/** The highest durable sequence of a Session, or 0. */
export const readSessionStreamHead = (
  database: DatabaseSync,
  sessionId: string,
): number =>
  decodeHeadRow(
    database
      .prepare(
        `SELECT MAX(sequence) AS head FROM session_stream_records
        WHERE session_id = ?`,
      )
      .get(sessionId),
  ).head ?? 0;

export type SessionStreamRange = {
  readonly afterSequence: number;
  readonly sessionId: string;
  readonly throughSequence: number;
};

/** Records and stored bytes a replay of the range would carry. */
export const measureSessionStreamRange = (
  database: DatabaseSync,
  range: SessionStreamRange,
): { readonly bytes: number; readonly records: number } => {
  const row = decodeCountRow(
    database
      .prepare(
        `SELECT COUNT(*) AS records, SUM(length(CAST(record_json AS BLOB))) AS bytes
        FROM session_stream_records
        WHERE session_id = ? AND sequence > ? AND sequence <= ?`,
      )
      .get(range.sessionId, range.afterSequence, range.throughSequence),
  );
  return { bytes: row.bytes ?? 0, records: row.records };
};

export const listSessionStreamRecords = (
  database: DatabaseSync,
  range: SessionStreamRange & { readonly limit: number },
): SessionStreamRecord[] =>
  recordsFromRows(
    database
      .prepare(
        `SELECT record_json AS recordJson FROM session_stream_records
        WHERE session_id = ? AND sequence > ? AND sequence <= ?
        ORDER BY sequence LIMIT ?`,
      )
      .all(
        range.sessionId,
        range.afterSequence,
        range.throughSequence,
        range.limit,
      ),
  );

/** The newest records up to a position, oldest first, within both bounds. */
export const listSessionStreamTail = (
  database: DatabaseSync,
  input: {
    readonly limit: number;
    readonly maximumBytes: number;
    readonly sessionId: string;
    readonly throughSequence: number;
  },
): SessionStreamRecord[] => {
  const rows = decodeRecordRows(
    database
      .prepare(
        `SELECT record_json AS recordJson FROM session_stream_records
        WHERE session_id = ? AND sequence <= ?
        ORDER BY sequence DESC LIMIT ?`,
      )
      .all(input.sessionId, input.throughSequence, input.limit),
  );
  let bytes = 0;
  const kept = rows.filter((row) => {
    bytes += Buffer.byteLength(row.recordJson, "utf8");
    return bytes <= input.maximumBytes;
  });
  return kept.reverse().map((row) => decodeStoredRecord(row.recordJson));
};

/** The `item.started` records of exact items, oldest first. */
export const readSessionStreamItemStarts = (
  database: DatabaseSync,
  sessionId: string,
  itemIds: readonly string[],
): SessionStreamRecord[] =>
  itemIds.length === 0
    ? []
    : recordsFromRows(
        database
          .prepare(
            `SELECT record_json AS recordJson FROM session_stream_records
            WHERE session_id = ? AND record_type = 'item.started'
              AND item_id IN (SELECT value FROM json_each(?))
            ORDER BY sequence`,
          )
          .all(sessionId, JSON.stringify(itemIds)),
      );

export const sessionStreamSessionExists = (
  database: DatabaseSync,
  sessionId: string,
): boolean =>
  database
    .prepare("SELECT 1 AS present FROM sessions WHERE session_id = ?")
    .get(sessionId) !== undefined;

const startedWithoutCompletion = (
  database: DatabaseSync,
  sql: string,
): SessionStreamRecord[] =>
  decodeDanglingRows(database.prepare(sql).all()).map((row) =>
    decodeStoredRecord(row.recordJson),
  );

/**
 * Turns whose first start has no completion, oldest first per Session. A turn
 * that continued after a Node stop has a later start too.
 */
const danglingTurns = (database: DatabaseSync) =>
  startedWithoutCompletion(
    database,
    `SELECT started.record_json AS recordJson
    FROM session_stream_records AS started
    WHERE started.record_type = 'turn.started'
      AND NOT EXISTS (
        SELECT 1 FROM session_stream_records AS completed
        WHERE completed.record_type = 'turn.completed'
          AND completed.session_id = started.session_id
          AND completed.turn_id = started.turn_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM session_stream_records AS earlier
        WHERE earlier.record_type = 'turn.started'
          AND earlier.session_id = started.session_id
          AND earlier.turn_id = started.turn_id
          AND earlier.sequence < started.sequence
      )
    ORDER BY started.session_id, started.sequence`,
  );

/**
 * The stop cut the turn and it may still continue as itself: still in
 * flight, for the start to continue or settle, or continued and waiting in
 * its queue. Its journal turn stays open until it completes.
 */
const continuable = (database: DatabaseSync, turnId: string): boolean =>
  database
    .prepare(
      `SELECT 1 AS found FROM session_turns
       WHERE turn_id = ? AND (state IN ('dispatching', 'running')
         OR (state = 'queued' AND resume_text IS NOT NULL))`,
    )
    .get(turnId) !== undefined;

/** The open items of one dangling turn, oldest first; uses the turns index. */
const danglingItemsOf = (database: DatabaseSync, turn: SessionStreamRecord) =>
  decodeDanglingRows(
    database
      .prepare(
        `SELECT started.record_json AS recordJson
        FROM session_stream_records AS started
        WHERE started.record_type = 'item.started'
          AND started.session_id = ? AND started.turn_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM session_stream_records AS completed
            WHERE completed.session_id = started.session_id
              AND completed.item_id = started.item_id
              AND completed.record_type = 'item.completed'
          )
        ORDER BY started.sequence`,
      )
      .all(turn.sessionId, turn.turnId),
  ).map((row) => decodeStoredRecord(row.recordJson));

const settlement = (
  started: SessionStreamRecord,
  input: { readonly epoch: string; readonly recordedAt: string },
  sequence: number,
): SessionStreamRecord | undefined => {
  const fields = {
    epoch: input.epoch,
    recordedAt: input.recordedAt,
    schemaVersion: SESSION_STREAM_SCHEMA_VERSION,
    sequence,
    sessionId: started.sessionId,
    turnId: started.turnId,
  } as const;
  if (started.type === "item.started")
    return {
      ...fields,
      item: started.item,
      itemId: started.itemId,
      status: "incomplete",
      type: "item.completed",
    };
  if (started.type === "turn.started")
    return { ...fields, status: "interrupted", type: "turn.completed" };
  return undefined;
};

/** What a settle wrote, and the open turns it left for a continue. */
export type SessionStreamSettlement = {
  /** The turns the stop cut that may continue as themselves, open still. */
  readonly kept: readonly string[];
  readonly records: number;
};

/**
 * After a stop, closes every item an earlier epoch left open, and every turn
 * but those that may continue as themselves, so each turn settles once in
 * durable history. A start settles again once it has decided which cut turns
 * continue.
 */
export const settleDanglingSessionStreams = (
  database: DatabaseSync,
  input: { readonly epoch: string; readonly recordedAt: string },
): SessionStreamSettlement => {
  const turns = danglingTurns(database);
  const kept = turns.filter((turn) => continuable(database, turn.turnId));
  const dangling = {
    items: turns.flatMap((turn) => danglingItemsOf(database, turn)),
    turns: turns.filter((turn) => !kept.includes(turn)),
  };
  const heads = new Map<string, number>();
  const next = (sessionId: string): number => {
    const head =
      heads.get(sessionId) ?? readSessionStreamHead(database, sessionId);
    heads.set(sessionId, head + 1);
    return head + 1;
  };
  const records = [...dangling.items, ...dangling.turns].flatMap((started) => {
    const record = settlement(started, input, next(started.sessionId));
    return record === undefined ? [] : [record];
  });
  return {
    kept: kept.map((turn) => turn.turnId),
    records: appendSessionStreamRecords(database, records),
  };
};
