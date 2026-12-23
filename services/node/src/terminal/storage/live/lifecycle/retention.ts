import type { DatabaseSync } from "node:sqlite";

import { TERMINAL_HISTORY_RETENTION_MS } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import { advanceLiveTerminalSqliteInteger } from "../../record/index.js";

const MAX_TERMINAL_DURABLE_EVENTS = 50_000;

/** Retention of durable lifecycle events; output is never stored (D-175). */
type LiveRetentionPolicy = {
  readonly historyRetentionMs: number;
  readonly maximumEvents: number;
};

const productionPolicy: LiveRetentionPolicy = {
  historyRetentionMs: TERMINAL_HISTORY_RETENTION_MS,
  maximumEvents: MAX_TERMINAL_DURABLE_EVENTS,
};

const validatePolicy = (policy: LiveRetentionPolicy): LiveRetentionPolicy => {
  if (
    Object.values(policy).some(
      (value) => !Number.isSafeInteger(value) || value < 1,
    ) ||
    policy.maximumEvents < 2 ||
    policy.historyRetentionMs > productionPolicy.historyRetentionMs ||
    policy.maximumEvents > productionPolicy.maximumEvents
  ) {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The live Terminal retention policy is invalid.",
    );
  }
  return policy;
};

type SessionEventHead = {
  readonly eventHead: string;
  readonly generation: number;
};

const readSessionEventHead = (
  database: DatabaseSync,
  terminalId: string,
): SessionEventHead => {
  const row = database
    .prepare(
      `SELECT generation, CAST(event_head AS TEXT) AS eventHead
       FROM terminal_live_sessions WHERE terminal_id = ?`,
    )
    .get(terminalId) as SessionEventHead | undefined;
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The live Terminal was not found.",
    );
  }
  return row;
};

type EventSlotInput = {
  readonly maximumEvents: number;
  readonly requiredSlots: number;
  readonly terminalId: string;
};

const pruneEventsForInsert = (
  database: DatabaseSync,
  input: EventSlotInput,
): boolean => {
  const count = (
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM terminal_live_events
         WHERE terminal_id = ?`,
      )
      .get(input.terminalId) as { readonly count: number }
  ).count;
  const removeCount = Math.max(
    0,
    count + input.requiredSlots - input.maximumEvents,
  );
  if (removeCount === 0) return false;
  database
    .prepare(
      `DELETE FROM terminal_live_events
       WHERE terminal_id = ? AND event_cursor IN (
         SELECT event_cursor FROM terminal_live_events
         WHERE terminal_id = ? ORDER BY event_cursor LIMIT ?
       )`,
    )
    .run(input.terminalId, input.terminalId, removeCount);
  return true;
};

const reserveEventSlots = (
  database: DatabaseSync,
  input: EventSlotInput & { readonly gapAlreadyRequired: boolean },
): boolean => {
  const count = (
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM terminal_live_events
         WHERE terminal_id = ?`,
      )
      .get(input.terminalId) as { readonly count: number }
  ).count;
  const retentionGapRequired =
    count + input.requiredSlots > input.maximumEvents;
  pruneEventsForInsert(database, {
    maximumEvents: input.maximumEvents,
    requiredSlots:
      input.requiredSlots +
      (retentionGapRequired && !input.gapAlreadyRequired ? 1 : 0),
    terminalId: input.terminalId,
  });
  return retentionGapRequired;
};

const readOldestEventCursor = (
  database: DatabaseSync,
  terminalId: string,
  fallback: bigint,
): bigint => {
  const oldest = database
    .prepare(
      `SELECT CAST(MIN(event_cursor) AS TEXT) AS oldest FROM terminal_live_events
       WHERE terminal_id = ?`,
    )
    .get(terminalId) as { readonly oldest: null | string };
  return oldest.oldest === null ? fallback : BigInt(oldest.oldest);
};

const insertGap = (
  database: DatabaseSync,
  terminalId: string,
  recordedAt: string,
): bigint => {
  const session = readSessionEventHead(database, terminalId);
  const cursor = advanceLiveTerminalSqliteInteger(session.eventHead);
  const oldestAvailableCursor = readOldestEventCursor(
    database,
    terminalId,
    cursor,
  );
  const metadata = JSON.stringify({
    headCursor: String(cursor),
    oldestAvailableCursor: String(oldestAvailableCursor),
    reason: "cursor_expired",
    recovery: "resync-required",
  });
  database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, metadata_json,
        recorded_at
      ) VALUES (?, ?, ?, 'gap', ?, ?)`,
    )
    .run(terminalId, cursor, session.generation, metadata, recordedAt);
  return cursor;
};

export type CleanupLiveTerminalHistoryResult = {
  readonly eventsDeleted: number;
  readonly terminalsCleaned: number;
};

const readExpiredTerminalIds = (
  database: DatabaseSync,
  cutoff: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT terminal_id AS terminalId FROM terminal_live_sessions
       WHERE state IN ('exited', 'disconnected') AND updated_at <= ?
       ORDER BY updated_at, terminal_id`,
    )
    .all(cutoff)
    .map((row) => (row as { readonly terminalId: string }).terminalId);

const deleteTerminalHistory = (
  database: DatabaseSync,
  terminalId: string,
): number =>
  Number(
    database
      .prepare(`DELETE FROM terminal_live_events WHERE terminal_id = ?`)
      .run(terminalId).changes,
  );

const cleanupHistoryInTransaction = (
  database: DatabaseSync,
  terminalIds: readonly string[],
): CleanupLiveTerminalHistoryResult => {
  const eventsDeleted = terminalIds.reduce(
    (total, terminalId) => total + deleteTerminalHistory(database, terminalId),
    0,
  );
  return { eventsDeleted, terminalsCleaned: terminalIds.length };
};

export const cleanupExpiredLiveTerminalHistory = (
  database: DatabaseSync,
  nowEpochMilliseconds: number,
  policy: LiveRetentionPolicy = productionPolicy,
): CleanupLiveTerminalHistoryResult => {
  const admittedPolicy = validatePolicy(policy);
  const cutoff = new Date(
    nowEpochMilliseconds - admittedPolicy.historyRetentionMs,
  ).toISOString();
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = cleanupHistoryInTransaction(
      database,
      readExpiredTerminalIds(database, cutoff),
    );
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export const liveTerminalRetentionInternals = {
  insertGap,
  productionPolicy,
  pruneEventsForInsert,
  reserveEventSlots,
} as const;
