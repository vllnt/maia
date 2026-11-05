import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { rowOverheadBytes } from "./row-overhead.js";

/** Rows recorded longer ago than this have expired. A constant until Node settings exist. */
export const retentionMaxAgeMs = 14 * 24 * 60 * 60 * 1000;

/** A safety valve: the journal prunes before 14 days when it passes this size. */
export const retentionMaxBytes = 64 * 1024 * 1024;

/** Internal gate: off until every consumer of event history discloses pruned cursors; slice 5 of EV0e removes it. Webhook `session.ended` and `session.blocked` classification reads earlier start events, which pruning can delete; limits.test.ts holds this gate shut until a fix lands. */
export const retentionEnabled = false as boolean;

/** How far the journal runs past its limits. */
export type EventRetention = {
  readonly excessBytes: number;
  /** Milliseconds since the lowest retained row carries; zero if its time runs ahead of the clock, absent for an empty journal. */
  readonly oldestAgeMs?: number;
};

/** Size alone speeds the pruner up. Expired rows go at one batch per run. */
export const isOverSize = (retention: EventRetention): boolean =>
  retention.excessBytes > 0;

/** The journal's logical size from its counters: payload bytes plus per-row overhead. A missing meta row fails. */
export const logicalBytes = (database: DatabaseSync): number => {
  const row = database
    .prepare(
      "SELECT payload_bytes + row_count * ? AS logical FROM event_journal_meta",
    )
    .get(rowOverheadBytes);
  if (typeof row?.logical !== "number") {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The event journal counters are missing or unreadable.",
    );
  }
  return row.logical;
};

/** Reads the retention state from the counters and the lowest row. */
export const readEventRetention = (
  database: DatabaseSync,
  nowMs: number,
): EventRetention => {
  const oldest = database
    .prepare(
      "SELECT ts_ms AS oldest FROM domain_events ORDER BY global_sequence LIMIT 1",
    )
    .get()?.oldest;
  return {
    excessBytes: Math.max(0, logicalBytes(database) - retentionMaxBytes),
    ...(typeof oldest === "number"
      ? { oldestAgeMs: Math.max(0, nowMs - oldest) }
      : {}),
  };
};
