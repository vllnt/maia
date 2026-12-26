import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, test } from "vitest";

import { makeSessionTestDatabase } from "../../../../testing/database/index.js";
import { seedRunningLiveTerminal } from "../../../../testing/processes/index.js";
import {
  listTerminalEvents,
  MAX_SIGNED_SQLITE_INTEGER,
} from "../../record/index.js";

import {
  cleanupExpiredLiveTerminalHistory,
  liveTerminalRetentionInternals,
} from "./retention.js";

const recordedAt = "2026-08-12T01:00:00.000Z";
const { insertGap, reserveEventSlots } = liveTerminalRetentionInternals;

const eventRows = (database: DatabaseSync, terminalId: string) =>
  database
    .prepare(
      `SELECT event_cursor AS cursor, event_type AS type
       FROM terminal_live_events WHERE terminal_id = ? ORDER BY event_cursor`,
    )
    .all(terminalId)
    .map((row) => ({ ...row }));

const countRows = (
  database: DatabaseSync,
  table: string,
  terminalId: string,
): number =>
  (
    database
      .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE terminal_id = ?`)
      .get(terminalId) as { readonly count: number }
  ).count;

const setEventHead = (
  database: DatabaseSync,
  terminalId: string,
  head: bigint,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_sessions SET event_head = ? WHERE terminal_id = ?`,
    )
    .run(head, terminalId);
};

describe("live Terminal event retention", () => {
  let database = makeSessionTestDatabase();

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  test("prunes the oldest events and reports the gap the next event needs", () => {
    const terminalId = "terminal_retention_events";
    seedRunningLiveTerminal(database, terminalId);
    [1, 2, 3].forEach(() => insertGap(database, terminalId, recordedAt));

    assert.equal(
      reserveEventSlots(database, {
        gapAlreadyRequired: false,
        maximumEvents: 10,
        requiredSlots: 1,
        terminalId,
      }),
      false,
    );
    assert.equal(eventRows(database, terminalId).length, 3);
    assert.equal(
      reserveEventSlots(database, {
        gapAlreadyRequired: false,
        maximumEvents: 3,
        requiredSlots: 1,
        terminalId,
      }),
      true,
    );
    assert.equal(insertGap(database, terminalId, recordedAt), 4n);
    assert.deepEqual(eventRows(database, terminalId), [
      { cursor: 3, type: "gap" },
      { cursor: 4, type: "gap" },
    ]);
    const gap = database
      .prepare(
        `SELECT metadata_json AS metadata FROM terminal_live_events
         WHERE terminal_id = ? AND event_cursor = 4`,
      )
      .get(terminalId) as { readonly metadata: string };
    assert.deepEqual(JSON.parse(gap.metadata), {
      headCursor: "4",
      oldestAvailableCursor: "3",
      reason: "cursor_expired",
      recovery: "resync-required",
    });
  });

  test("cleans seven-day inactive events while retaining authority identities", () => {
    const terminalId = "terminal_retention_inactive";
    const runningId = "terminal_retention_running";
    seedRunningLiveTerminal(database, terminalId);
    seedRunningLiveTerminal(database, runningId);
    insertGap(database, terminalId, recordedAt);
    insertGap(database, runningId, recordedAt);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET state = 'exited', revision = 3, exit_observed_at = ?, updated_at = ?
         WHERE terminal_id = ?`,
      )
      .run(recordedAt, recordedAt, terminalId);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET cleanup_state = 'known_identity_members_complete', revision = 4,
           updated_at = ? WHERE terminal_id = ?`,
      )
      .run(recordedAt, terminalId);

    const now = Date.parse(recordedAt) + 1001;
    assert.deepEqual(
      cleanupExpiredLiveTerminalHistory(database, now, {
        historyRetentionMs: 1000,
        maximumEvents: 10,
      }),
      { eventsDeleted: 1, terminalsCleaned: 1 },
    );
    assert.equal(countRows(database, "terminal_live_events", terminalId), 0);
    assert.equal(countRows(database, "terminal_live_events", runningId), 1);
    assert.equal(countRows(database, "terminal_live_sessions", terminalId), 1);
    assert.equal(
      countRows(database, "terminal_live_generations", terminalId),
      1,
    );
  });

  test("preserves exact decimal event cursors above Number.MAX_SAFE_INTEGER across replay", () => {
    const terminalId = "terminal_retention_bigint_cursor";
    const before = 9_007_199_254_740_991n;
    seedRunningLiveTerminal(database, terminalId);
    setEventHead(database, terminalId, before);

    assert.equal(
      insertGap(database, terminalId, recordedAt),
      9_007_199_254_740_992n,
    );
    assert.equal(
      insertGap(database, terminalId, recordedAt),
      9_007_199_254_740_993n,
    );
    const parameters = {
      afterTerminalCursor: before.toString(),
      limit: 1,
      terminalId,
    };
    const first = listTerminalEvents(database, parameters);
    const replayed = listTerminalEvents(database, parameters);
    const [item] = first.items;
    assert.deepEqual(first, replayed);
    assert.equal("oldestRetainedCursor" in first, false);
    assert.deepEqual(
      {
        head: first.headTerminalCursor,
        item: item !== undefined && "cursor" in item ? item.cursor : undefined,
        next: first.nextTerminalCursor,
      },
      {
        head: "9007199254740993",
        item: "9007199254740992",
        next: "9007199254740992",
      },
    );
  });

  test("refuses an event once the event cursor is exhausted", () => {
    const terminalId = "terminal_retention_event_exhausted";
    seedRunningLiveTerminal(database, terminalId);
    setEventHead(database, terminalId, MAX_SIGNED_SQLITE_INTEGER);

    assert.throws(
      () => insertGap(database, terminalId, recordedAt),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "saturated",
    );
    assert.deepEqual(eventRows(database, terminalId), []);
  });
});
