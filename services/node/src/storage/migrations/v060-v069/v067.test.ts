import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { listTerminalEvents } from "../../../terminal/storage/index.js";
import { seedSessionTestWorkspace } from "../../../testing/database.js";
import { seedRunningLiveTerminal } from "../../../testing/live-terminal.js";
import {
  databaseFilesHoldOutput,
  tablesHoldingOutput,
} from "../../../testing/stored-output.js";
import {
  applyMigrations,
  configureDatabase,
  rewriteIfScrubPending,
} from "../../schema/index.js";

/** The one place this test names its migration; renumbering edits it with the file name. */
const version = 67;
const now = "2026-10-28T10:00:00.000Z";
const terminalId = "terminal_stored_output";
const marker = Buffer.from("MAIA-TM2A-STORED-OUTPUT-4b1d0c\n", "utf8");
const markerDigest = createHash("sha256").update(marker).digest("hex");
const roots: string[] = [];

afterEach(() => {
  roots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

const openFileAt = (schemaVersion: number) => {
  const root = mkdtempSync(join(tmpdir(), "maia-output-migration-"));
  roots.push(root);
  const path = join(root, "maia.sqlite");
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, schemaVersion, now);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  seedRunningLiveTerminal(database, terminalId);
  return { database, path };
};

const gapMetadata = JSON.stringify({
  headCursor: "2",
  oldestAvailableCursor: "1",
  reason: "cursor_expired",
  recovery: "resync-required",
});

/** What the previous version stored for one line of output, beside a gap event. */
const storeOutputBefore = (database: DatabaseSync): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_chunks(
        terminal_id, chunk_cursor, generation, content, byte_length,
        line_count, content_digest, recorded_at
      ) VALUES (?, 1, 1, ?, ?, 1, ?, ?)`,
    )
    .run(terminalId, marker, marker.byteLength, markerDigest, now);
  database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, chunk_cursor,
        metadata_json, recorded_at
      ) VALUES (?, 1, 1, 'output', 1, ?, ?)`,
    )
    .run(
      terminalId,
      JSON.stringify({ byteLength: marker.byteLength, digest: markerDigest }),
      now,
    );
  database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, metadata_json,
        recorded_at
      ) VALUES (?, 2, 1, 'gap', ?, ?)`,
    )
    .run(terminalId, gapMetadata, now);
};

/** Output the previous version already evicted: its pages sit free in the file. */
const evictOutputBefore = (database: DatabaseSync): void => {
  const content = Buffer.concat(Array.from({ length: 32 }, () => marker));
  const insert = database.prepare(
    `INSERT INTO terminal_live_chunks(
      terminal_id, chunk_cursor, generation, content, byte_length,
      line_count, content_digest, recorded_at
    ) VALUES (?, ?, 1, ?, ?, 32, ?, ?)`,
  );
  Array.from({ length: 64 }, (_, index) => index + 1).forEach((cursor) => {
    insert.run(
      terminalId,
      cursor,
      content,
      content.byteLength,
      markerDigest,
      now,
    );
  });
  database.exec("DELETE FROM terminal_live_chunks");
  database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
};

const sessionMetadata = (database: DatabaseSync) => ({
  ...database
    .prepare(
      `SELECT terminal_id, generation, state, cleanup_state, revision,
        event_head, mutation_head, native_operation_head, columns, rows,
        created_at, updated_at
       FROM terminal_live_sessions WHERE terminal_id = ?`,
    )
    .get(terminalId),
});

const columnNames = (database: DatabaseSync, table: string) =>
  database
    .prepare(`SELECT name FROM pragma_table_info(?)`)
    .all(table)
    .map((row) => String(row.name));

const insertEvent = (
  database: DatabaseSync,
  input: { readonly cursor: number; readonly type: string },
) =>
  database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, metadata_json,
        recorded_at
      ) VALUES (?, ?, 1, ?, '{}', ?)`,
    )
    .run(terminalId, input.cursor, input.type, now);

describe("terminal output migration: output is never stored", () => {
  it("drops stored output and its accounting while keeping terminal metadata", () => {
    const { database, path } = openFileAt(version - 1);
    storeOutputBefore(database);
    expect(tablesHoldingOutput(database, marker)).toEqual([
      "terminal_live_chunks.content",
      "terminal_live_chunks.content_digest",
      "terminal_live_events.metadata_json",
    ]);
    expect(databaseFilesHoldOutput(path, marker)).toBe(true);
    const before = sessionMetadata(database);

    applyMigrations(database, version, now);
    rewriteIfScrubPending(database);

    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_schema
           WHERE name LIKE 'terminal_live_chunks%' ORDER BY name`,
        )
        .all(),
    ).toEqual([]);
    expect(
      columnNames(database, "terminal_live_sessions").filter((name) =>
        ["chunk_head", "retained_bytes", "retained_lines"].includes(name),
      ),
    ).toEqual([]);
    expect(columnNames(database, "terminal_live_events")).not.toContain(
      "chunk_cursor",
    );
    expect(sessionMetadata(database)).toEqual(before);
    expect(
      database
        .prepare(
          `SELECT event_cursor AS cursor, event_type AS type, metadata_json AS metadata
           FROM terminal_live_events WHERE terminal_id = ?`,
        )
        .all(terminalId)
        .map((row) => ({ ...row })),
    ).toEqual([{ cursor: 2, metadata: gapMetadata, type: "gap" }]);
    const events = listTerminalEvents(database, {
      afterTerminalCursor: "0",
      limit: 8,
      terminalId,
    });
    expect(events.headTerminalCursor).toBe("2");
    expect(events.items).toMatchObject([{ cursor: "2", type: "gap" }]);
    expect(tablesHoldingOutput(database, marker)).toEqual([]);
    database.close();
    expect(databaseFilesHoldOutput(path, marker)).toBe(false);
  });

  it("scrubs output that the previous version evicted before the upgrade", () => {
    const { database, path } = openFileAt(version - 1);
    evictOutputBefore(database);
    expect(tablesHoldingOutput(database, marker)).toEqual([]);
    expect(databaseFilesHoldOutput(path, marker)).toBe(true);

    applyMigrations(database, version, now);
    rewriteIfScrubPending(database);
    database.close();

    expect(databaseFilesHoldOutput(path, marker)).toBe(false);
  });

  it("keeps the event and session constraints and refuses output events", () => {
    const { database } = openFileAt(version - 1);
    storeOutputBefore(database);
    applyMigrations(database, version, now);
    rewriteIfScrubPending(database);

    expect(() => insertEvent(database, { cursor: 3, type: "output" })).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() => insertEvent(database, { cursor: 4, type: "cleanup" })).toThrow(
      /terminal_live_event_sequence_invalid/u,
    );
    insertEvent(database, { cursor: 3, type: "cleanup" });
    expect(
      database
        .prepare(
          `SELECT event_head AS head FROM terminal_live_sessions
           WHERE terminal_id = ?`,
        )
        .get(terminalId),
    ).toEqual({ head: 3 });
    expect(() => {
      database.exec(`UPDATE terminal_live_events SET metadata_json = '{}'`);
    }).toThrow(/terminal_live_event_immutable/u);

    seedRunningLiveTerminal(database, "terminal_after_migration");
    expect(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_sessions(
            terminal_id, generation, state, cleanup_state, revision,
            columns, rows, created_at, updated_at
          ) VALUES ('terminal_after_migration', 1, 'running', 'pending', 1,
            80, 24, ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/terminal_live_initial_state_invalid/u);
    database.close();
  });
});
