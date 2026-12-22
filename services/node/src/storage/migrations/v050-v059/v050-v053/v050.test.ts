import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-02T10:00:00.000Z";

const open = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 50, now);
  return database;
};

const insert = (
  database: DatabaseSync,
  record: {
    /** Empty for a turn record, stored as NULL. */
    readonly itemId: string;
    readonly sequence: number;
    readonly type: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO session_stream_records(session_id, sequence, record_type,
         turn_id, item_id, epoch, record_json, recorded_at)
       VALUES ('session_01', ?, ?, 'turn_01', NULLIF(?, ''), 'epoch_01', '{}', ?)`,
    )
    .run(record.sequence, record.type, record.itemId, now);

describe("migration 50: Session stream records", () => {
  it("keeps one durable record per Session sequence", () => {
    const database = open();
    insert(database, { itemId: "", sequence: 1, type: "turn.started" });
    expect(() =>
      insert(database, { itemId: "item_2", sequence: 1, type: "item.started" }),
    ).toThrow();
    database.close();
  });

  it("refuses deltas and an item ID on a turn record", () => {
    const database = open();
    expect(() =>
      insert(database, { itemId: "item_1", sequence: 1, type: "item.delta" }),
    ).toThrow();
    expect(() =>
      insert(database, { itemId: "item_1", sequence: 1, type: "turn.started" }),
    ).toThrow();
    expect(() =>
      insert(database, { itemId: "", sequence: 1, type: "item.completed" }),
    ).toThrow();
    database.close();
  });

  it("refuses updates but allows a later purge", () => {
    const database = open();
    insert(database, { itemId: "", sequence: 1, type: "turn.started" });
    expect(() =>
      database
        .prepare("UPDATE session_stream_records SET record_json = '[]'")
        .run(),
    ).toThrow(/immutable/u);
    database.prepare("DELETE FROM session_stream_records").run();
    const remaining = database
      .prepare("SELECT count(*) AS count FROM session_stream_records")
      .get();
    database.close();
    expect(remaining?.count).toBe(0);
  });
});
