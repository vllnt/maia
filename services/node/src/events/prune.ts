import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import { rowOverheadBytes } from "./row-overhead.js";

/** What one prune batch removes. */
export type PruneInput = {
  /** Rows recorded before this time (milliseconds since the epoch) have expired. */
  readonly cutoffMs: number;
  /** The most rows one batch deletes. */
  readonly limit: number;
  /** The logical size to reach: payload bytes plus the overhead of every row. */
  readonly maxBytes: number;
};

export type PruneResult = {
  readonly deleted: number;
  /** True when the limit stopped the batch and the next row also qualifies. */
  readonly more: boolean;
};

type Candidate = {
  readonly bytes: number;
  readonly seq: bigint;
  readonly tsMs: number;
};

/** The largest sequence a wire cursor holds. The row stored there is never pruned. */
const MAX_SEQUENCE = 9_223_372_036_854_775_807n;

const sizeOf = (bytes: number): number => bytes + rowOverheadBytes;

const countersSchema = Schema.Struct({
  payloadBytes: Schema.Number,
  rowCount: Schema.Number,
});
const decodeCounters = Schema.decodeUnknownSync(countersSchema);

/**
 * The journal's logical size from its counters: payload bytes plus per-row
 * overhead. A missing or unreadable meta row fails before the batch removes a row.
 */
const logicalBytes = (database: DatabaseSync): number => {
  try {
    const row = decodeCounters(
      database
        .prepare(
          "SELECT row_count AS rowCount, payload_bytes AS payloadBytes FROM event_journal_meta",
        )
        .get(),
    );
    return row.payloadBytes + row.rowCount * rowOverheadBytes;
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The event journal counters are missing or unreadable.",
    );
  }
};

/**
 * The oldest rows, one past the limit so the batch can say whether more remain.
 * This leaves out the row at the largest sequence: the counter cannot issue past
 * it, so keeping it means the journal is never empty at that head and
 * `head + 1` always fits a wire cursor.
 */
const oldestRows = (database: DatabaseSync, limit: number): Candidate[] => {
  const statement = database.prepare(
    `SELECT global_sequence AS seq, ts_ms AS tsMs,
       length(CAST(payload_json AS BLOB)) AS bytes
     FROM domain_events WHERE global_sequence < ?
     ORDER BY global_sequence LIMIT ?`,
  );
  statement.setReadBigInts(true);
  return statement.all(MAX_SEQUENCE, limit + 1).map((row) => ({
    bytes: Number(row.bytes),
    seq: row.seq as bigint,
    tsMs: Number(row.tsMs),
  }));
};

/**
 * The prefix to delete: rows while each one has expired or the journal is
 * still over its size limit. The first row that is neither ends the prefix, so
 * a fresh row is never deleted and no hole appears behind it.
 */
const qualifying = (
  rows: readonly Candidate[],
  input: PruneInput,
  logical: number,
): readonly Candidate[] => {
  let remaining = logical;
  const stop = rows.findIndex((row) => {
    if (row.tsMs >= input.cutoffMs && remaining <= input.maxBytes) return true;
    remaining -= sizeOf(row.bytes);
    return false;
  });
  return stop === -1 ? rows : rows.slice(0, stop);
};

const validated = (input: PruneInput): void => {
  const valid =
    Number.isFinite(input.cutoffMs) &&
    Number.isSafeInteger(input.limit) &&
    input.limit >= 1 &&
    Number.isSafeInteger(input.maxBytes) &&
    input.maxBytes >= 0;
  if (!valid)
    throw makeNodeRuntimeError(
      "storage_failed",
      "The event journal prune limits are invalid.",
    );
};

/**
 * Deletes the oldest journal rows that have expired or exceed the size limit,
 * at most `limit` in one IMMEDIATE transaction. Selection, delete and the
 * counter triggers all run under the write lock, so the counters stay equal to
 * the journal and a failure rolls everything back. The retained rows stay a
 * contiguous suffix by sequence; `sqlite_sequence` and `last_event_id` keep the
 * head and the ID watermark.
 */
export const pruneOldest = (
  database: DatabaseSync,
  input: PruneInput,
): PruneResult => {
  validated(input);
  return inImmediateTransaction(database, () => {
    const rows = qualifying(
      oldestRows(database, input.limit),
      input,
      logicalBytes(database),
    );
    const batch = rows.slice(0, input.limit);
    const last = batch.at(-1);
    if (last === undefined) return { deleted: 0, more: false };
    const { changes } = database
      .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
      .run(last.seq);
    return { deleted: Number(changes), more: rows.length > batch.length };
  });
};
