import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { MAX_TERMINAL_OUTPUT_CHUNK_BYTES } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, test } from "vitest";

import { makeSessionTestDatabase } from "../../session/storage/testing/database.js";

import { listTerminalEvents } from "./events.js";
import {
  appendLiveTerminalOutput,
  cleanupExpiredLiveTerminalHistory,
  liveTerminalRetentionInternals,
} from "./live-retention.js";
import { readTerminalChunks } from "./queries.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "./sqlite-counter.js";

const recordedAt = "2026-08-12T01:00:00.000Z";
const digest = "a".repeat(64);

const contentDigest = (content: Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

const insertReceipt = (
  database: DatabaseSync,
  terminalId: string,
  commandId: string,
): void => {
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, 'terminal.create', ?, '{"accepted":true}', 0, ?,
        'actor_local_user', 'terminal', ?)`,
    )
    .run(commandId, `receipt_${commandId}`, digest, recordedAt, terminalId);
};

const insertRunningLive = (
  database: DatabaseSync,
  terminalId: string,
): void => {
  database
    .prepare(
      `INSERT INTO terminals(
        terminal_id, workspace_id, workspace_revision, platform,
        unavailability_code, state, revision, chunk_head, created_at, updated_at
      ) VALUES (?, 'workspace_01', 2, 'darwin',
        'terminal_containment_unsupported', 'unavailable', 1, 0, ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, created_at, updated_at
      ) VALUES (?, 1, 'pending', ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_sessions(
        terminal_id, generation, state, cleanup_state, revision,
        columns, rows, created_at, updated_at
      ) VALUES (?, 1, 'creating', 'pending', 1, 80, 24, ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
  const commandId = `command_create_${terminalId}`;
  database
    .prepare(
      `INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
        request_digest, effect_phase, dispatch_state, created_at, updated_at
      ) VALUES (?, ?, 1, 1, 1, 'terminal.create', ?, 'native-effect',
        'prepared', ?, ?)`,
    )
    .run(commandId, terminalId, digest, recordedAt, recordedAt);
  database
    .prepare(
      `UPDATE terminal_live_mutations SET dispatch_state = 'dispatching',
        updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
  database
    .prepare(
      `UPDATE terminal_live_mutations SET dispatch_state = 'attempted',
        updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
  insertReceipt(database, terminalId, commandId);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'acknowledged',
         acknowledgement_command_id = command_id,
         acknowledgement_kind = 'process-started', acknowledgement_digest = ?,
         updated_at = ? WHERE command_id = ?`,
    )
    .run(digest, recordedAt, commandId);
  database
    .prepare(
      `UPDATE terminal_live_sessions SET state = 'running', revision = 2,
        updated_at = ? WHERE terminal_id = ?`,
    )
    .run(recordedAt, terminalId);
};

const append = (
  database: DatabaseSync,
  input: {
    readonly policy?: NonNullable<
      Parameters<typeof appendLiveTerminalOutput>[2]
    >;
    readonly terminalId: string;
    readonly text: string;
  },
) => {
  const content = Buffer.from(input.text, "utf8");
  return appendLiveTerminalOutput(
    database,
    {
      content,
      contentDigest: contentDigest(content),
      generation: 1,
      lineCount: [...content].filter((byte) => byte === 10).length,
      recordedAt,
      terminalId: input.terminalId,
    },
    input.policy ?? liveTerminalRetentionInternals.productionPolicy,
  );
};

const smallPolicy = {
  globalBytes: 100,
  historyRetentionMs: 1000,
  maximumChunks: 10,
  maximumEvents: 10,
  terminalBytes: 6,
  terminalLines: 10,
} as const;

describe("live Terminal output retention", () => {
  let database = makeSessionTestDatabase();

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  test("prunes the oldest terminal chunk and emits one durable gap before output", () => {
    const terminalId = "terminal_retention_local";
    insertRunningLive(database, terminalId);
    append(database, { policy: smallPolicy, terminalId, text: "aa\n" });
    append(database, { policy: smallPolicy, terminalId, text: "bb\n" });
    const result = append(database, {
      policy: smallPolicy,
      terminalId,
      text: "cc\n",
    });

    assert.deepEqual(result, {
      chunkCursor: 3n,
      eventCursor: 4n,
      gapTerminalIds: [terminalId],
      prunedBytes: 3,
      prunedChunks: 1,
    });
    assert.deepEqual(
      database
        .prepare(
          `SELECT chunk_cursor AS cursor FROM terminal_live_chunks
           WHERE terminal_id = ? ORDER BY chunk_cursor`,
        )
        .all(terminalId)
        .map((row) => ({ ...row })),
      [{ cursor: 2 }, { cursor: 3 }],
    );
    assert.deepEqual(
      database
        .prepare(
          `SELECT event_cursor AS cursor, event_type AS type
           FROM terminal_live_events WHERE terminal_id = ? ORDER BY event_cursor`,
        )
        .all(terminalId)
        .map((row) => ({ ...row })),
      [
        { cursor: 2, type: "output" },
        { cursor: 3, type: "gap" },
        { cursor: 4, type: "output" },
      ],
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT chunk_head AS chunkHead, event_head AS eventHead,
              retained_bytes AS retainedBytes, retained_lines AS retainedLines
             FROM terminal_live_sessions WHERE terminal_id = ?`,
          )
          .get(terminalId) as Record<string, unknown>),
      },
      { chunkHead: 3, eventHead: 4, retainedBytes: 6, retainedLines: 2 },
    );
  });

  test("prunes event history without deleting retained scrollback", () => {
    const terminalId = "terminal_retention_events";
    insertRunningLive(database, terminalId);
    const policy = {
      ...smallPolicy,
      maximumEvents: 2,
      terminalBytes: 100,
    } as const;
    append(database, { policy, terminalId, text: "a" });
    append(database, { policy, terminalId, text: "b" });
    const result = append(database, { policy, terminalId, text: "c" });

    assert.deepEqual(result.gapTerminalIds, [terminalId]);
    assert.equal(result.eventCursor, 4n);
    assert.deepEqual(
      database
        .prepare(
          `SELECT event_cursor AS cursor, event_type AS type
           FROM terminal_live_events WHERE terminal_id = ? ORDER BY event_cursor`,
        )
        .all(terminalId)
        .map((row) => ({ ...row })),
      [
        { cursor: 3, type: "gap" },
        { cursor: 4, type: "output" },
      ],
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM terminal_live_chunks
             WHERE terminal_id = ?`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      3,
    );
  });

  test("prunes global scrollback oldest-first and gaps the affected observer stream", () => {
    const firstId = "terminal_retention_global_first";
    const secondId = "terminal_retention_global_second";
    insertRunningLive(database, firstId);
    insertRunningLive(database, secondId);
    const policy = {
      ...smallPolicy,
      globalBytes: 6,
      terminalBytes: 10,
    } as const;
    append(database, { policy, terminalId: firstId, text: "aa\n" });
    append(database, { policy, terminalId: secondId, text: "bb\n" });
    const result = append(database, {
      policy,
      terminalId: secondId,
      text: "cc\n",
    });

    assert.deepEqual(result.gapTerminalIds, [firstId]);
    assert.deepEqual(
      database
        .prepare(
          `SELECT terminal_id AS terminalId, retained_bytes AS retainedBytes
           FROM terminal_live_sessions
           WHERE terminal_id IN (?, ?) ORDER BY terminal_id`,
        )
        .all(firstId, secondId)
        .map((row) => ({ ...row })),
      [
        { retainedBytes: 0, terminalId: firstId },
        { retainedBytes: 6, terminalId: secondId },
      ],
    );
    assert.deepEqual(
      database
        .prepare(
          `SELECT event_type AS type FROM terminal_live_events
           WHERE terminal_id = ? ORDER BY event_cursor`,
        )
        .all(firstId)
        .map((row) => ({ ...row })),
      [{ type: "gap" }],
    );
  });

  test("cleans seven-day inactive content while retaining authority identities", () => {
    const terminalId = "terminal_retention_inactive";
    insertRunningLive(database, terminalId);
    append(database, { terminalId, text: "output\n" });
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
    const result = cleanupExpiredLiveTerminalHistory(database, now, {
      ...smallPolicy,
      historyRetentionMs: 1000,
    });
    assert.deepEqual(result, {
      chunksDeleted: 1,
      eventsDeleted: 1,
      terminalsCleaned: 1,
    });
    assert.equal(
      (
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM terminal_live_sessions
             WHERE terminal_id = ?`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      1,
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM terminal_live_generations
             WHERE terminal_id = ?`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      1,
    );
  });

  test("admits the exact output chunk maximum, rejects +1, and rolls back bad digests", () => {
    const terminalId = "terminal_retention_chunk_bound";
    insertRunningLive(database, terminalId);
    const exact = Buffer.alloc(MAX_TERMINAL_OUTPUT_CHUNK_BYTES, 97);
    appendLiveTerminalOutput(database, {
      content: exact,
      contentDigest: contentDigest(exact),
      generation: 1,
      lineCount: 0,
      recordedAt,
      terminalId,
    });
    const tooLarge = Buffer.alloc(MAX_TERMINAL_OUTPUT_CHUNK_BYTES + 1, 97);
    assert.throws(() =>
      appendLiveTerminalOutput(database, {
        content: tooLarge,
        contentDigest: contentDigest(tooLarge),
        generation: 1,
        lineCount: 0,
        recordedAt,
        terminalId,
      }),
    );
    assert.throws(() =>
      appendLiveTerminalOutput(database, {
        content: Buffer.from("bad", "utf8"),
        contentDigest: digest,
        generation: 1,
        lineCount: 0,
        recordedAt,
        terminalId,
      }),
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT chunk_head AS chunkHead, event_head AS eventHead
             FROM terminal_live_sessions WHERE terminal_id = ?`,
          )
          .get(terminalId) as Record<string, unknown>),
      },
      { chunkHead: 1, eventHead: 1 },
    );
  });

  test("preserves exact decimal cursors above Number.MAX_SAFE_INTEGER across append and replay", () => {
    const terminalId = "terminal_retention_bigint_cursor";
    const before = 9_007_199_254_740_991n;
    assert.ok(before >= BigInt(Number.MAX_SAFE_INTEGER));
    insertRunningLive(database, terminalId);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET chunk_head = ?, event_head = ? WHERE terminal_id = ?`,
      )
      .run(before, before, terminalId);

    const first = append(database, { terminalId, text: "first\n" });
    const second = append(database, { terminalId, text: "second\n" });
    assert.deepEqual(first, {
      chunkCursor: 9_007_199_254_740_992n,
      eventCursor: 9_007_199_254_740_992n,
      gapTerminalIds: [],
      prunedBytes: 0,
      prunedChunks: 0,
    });
    assert.deepEqual(second, {
      chunkCursor: 9_007_199_254_740_993n,
      eventCursor: 9_007_199_254_740_993n,
      gapTerminalIds: [],
      prunedBytes: 0,
      prunedChunks: 0,
    });

    const readParameters = {
      afterChunkCursor: before.toString(),
      limit: 1,
      terminalId,
    };
    const eventParameters = {
      afterTerminalCursor: before.toString(),
      limit: 1,
      terminalId,
    };
    const firstRead = readTerminalChunks(database, readParameters);
    const firstList = listTerminalEvents(database, eventParameters);
    const replayedRead = readTerminalChunks(database, readParameters);
    const replayedList = listTerminalEvents(database, eventParameters);
    const firstListedEvent = firstList.items[0];
    assert.deepEqual(firstRead, replayedRead);
    assert.deepEqual(firstList, replayedList);
    assert.deepEqual(
      {
        head: firstRead.headChunkCursor,
        item: firstRead.items[0]?.cursor,
        next: firstRead.nextChunkCursor,
      },
      {
        head: "9007199254740993",
        item: "9007199254740992",
        next: "9007199254740992",
      },
    );
    assert.deepEqual(
      {
        head: firstList.headTerminalCursor,
        item:
          firstListedEvent !== undefined && "cursor" in firstListedEvent
            ? firstListedEvent.cursor
            : undefined,
        next: firstList.nextTerminalCursor,
      },
      {
        head: "9007199254740993",
        item: "9007199254740992",
        next: "9007199254740992",
      },
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT
              (SELECT COUNT(*) FROM terminal_live_chunks
                WHERE terminal_id = ?) AS chunks,
              (SELECT COUNT(*) FROM terminal_live_events
                WHERE terminal_id = ?) AS events`,
          )
          .get(terminalId, terminalId) as Record<string, unknown>),
      },
      { chunks: 2, events: 2 },
    );
  });

  test("rolls back the chunk write when the paired output event cursor is exhausted", () => {
    const terminalId = "terminal_retention_event_exhausted";
    insertRunningLive(database, terminalId);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET chunk_head = 0, event_head = ? WHERE terminal_id = ?`,
      )
      .run(MAX_SIGNED_SQLITE_INTEGER, terminalId);

    assert.throws(
      () => append(database, { terminalId, text: "never committed\n" }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "saturated",
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT CAST(chunk_head AS TEXT) AS chunkHead,
              CAST(event_head AS TEXT) AS eventHead,
              (SELECT COUNT(*) FROM terminal_live_chunks
                WHERE terminal_id = ?) AS chunks,
              (SELECT COUNT(*) FROM terminal_live_events
                WHERE terminal_id = ?) AS events
             FROM terminal_live_sessions WHERE terminal_id = ?`,
          )
          .get(terminalId, terminalId, terminalId) as Record<string, unknown>),
      },
      {
        chunkHead: "0",
        chunks: 0,
        eventHead: "9223372036854775807",
        events: 0,
      },
    );
  });
});
