import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";

import { logicalBytes } from "./limits.js";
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
  /** True when the journal was over its size limit, so the batch deleted by size and ignored age. */
  readonly bySize: boolean;
  readonly deleted: number;
  /** True when the limit stopped the batch and the next row also qualifies. */
  readonly more: boolean;
};

/** What the Node runs inside each batch's transaction. */
export type PruneSteps = {
  /** Runs before the delete with the last sequence it removes; a throw rolls the batch back. */
  readonly beforeDelete?: (through: bigint) => void;
  /** The oldest sequence a reader still needs: it and every later row stay. */
  readonly keepFrom?: () => bigint | undefined;
};

type Candidate = {
  readonly bytes: number;
  readonly seq: bigint;
  readonly tsMs: number;
};

/** The largest sequence a wire cursor holds. The row stored there is never pruned. */
const MAX_SEQUENCE = 9_223_372_036_854_775_807n;

const sizeOf = (bytes: number): number => bytes + rowOverheadBytes;

/**
 * The oldest rows, one past the limit so the batch can say whether more remain.
 * This leaves out the row at the largest sequence: the counter cannot issue past
 * it, so keeping it means the journal is never empty at that head and
 * `head + 1` always fits a wire cursor.
 */
const oldestRows = (
  database: DatabaseSync,
  limit: number,
  below: bigint,
): Candidate[] => {
  const statement = database.prepare(
    `SELECT global_sequence AS seq, ts_ms AS tsMs,
       length(CAST(payload_json AS BLOB)) AS bytes
     FROM domain_events WHERE global_sequence < ?
     ORDER BY global_sequence LIMIT ?`,
  );
  statement.setReadBigInts(true);
  return statement.all(below, limit + 1).map((row) => ({
    bytes: Number(row.bytes),
    seq: row.seq as bigint,
    tsMs: Number(row.tsMs),
  }));
};

/**
 * The prefix to delete. Over the size limit, rows go until the journal fits
 * and age does not count. Within the limit, rows go while they have expired. The
 * first row that does not qualify ends the prefix, so no hole appears behind it.
 */
const qualifying = (
  rows: readonly Candidate[],
  input: PruneInput,
  logical: number,
): readonly Candidate[] => {
  let remaining = logical;
  const bySize = logical > input.maxBytes;
  const stop = rows.findIndex((row) => {
    if (bySize ? remaining <= input.maxBytes : row.tsMs >= input.cutoffMs)
      return true;
    remaining -= sizeOf(row.bytes);
    return false;
  });
  return stop === -1 ? rows : rows.slice(0, stop);
};

/** Where the kept suffix starts: the oldest row a reader needs, or the row at the largest sequence. */
const keptFrom = (steps: PruneSteps): bigint => {
  const keep = steps.keepFrom?.();
  return keep !== undefined && keep < MAX_SEQUENCE ? keep : MAX_SEQUENCE;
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
 * Deletes the oldest journal rows, at most `limit` in one IMMEDIATE
 * transaction: by size while the journal is over its limit, otherwise the
 * expired rows. Selection, delete and the
 * counter triggers all run under the write lock, so the counters stay equal to
 * the journal and a failure rolls everything back. The retained rows stay a
 * contiguous suffix by sequence; `sqlite_sequence` and `last_event_id` keep the
 * head and the ID watermark. `keepFrom` stops the prefix before the oldest
 * row a reader still needs, size limit included; `beforeDelete` then lets
 * the readers that keep state derived from the journal catch up first.
 */
export const pruneOldest = (
  database: DatabaseSync,
  input: PruneInput,
  steps: PruneSteps = {},
): PruneResult => {
  validated(input);
  return inImmediateTransaction(database, () => {
    const logical = logicalBytes(database);
    const bySize = logical > input.maxBytes;
    const rows = qualifying(
      oldestRows(database, input.limit, keptFrom(steps)),
      input,
      logical,
    );
    const batch = rows.slice(0, input.limit);
    const last = batch.at(-1);
    if (last === undefined) return { bySize, deleted: 0, more: false };
    steps.beforeDelete?.(last.seq);
    const { changes } = database
      .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
      .run(last.seq);
    return {
      bySize,
      deleted: Number(changes),
      more: rows.length > batch.length,
    };
  });
};
