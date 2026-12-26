import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 129;
const now = "2026-12-04T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const insertTurn = (database: DatabaseSync, id: string, sequence: number) =>
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, sequence, command_id,
        state, input_text, revision, session_revision, created_at, updated_at)
        VALUES (?, 'session_1', ?, ?, 'queued', 'ask', 1, 1, ?, ?)`,
    )
    .run(id, sequence, `command_${id}`, now, now);

const setNative = (database: DatabaseSync, id: string, nativeId: string) =>
  database
    .prepare("UPDATE session_turns SET native_turn_id = ? WHERE turn_id = ?")
    .run(nativeId, id);

describe(`migration v${String(VERSION)}`, () => {
  it("keeps every turn without a native turn ID and takes one later", () => {
    const database = openAt(VERSION - 1);
    insertTurn(database, "turn_1", 1);
    applyMigrations(database, VERSION, now);
    insertTurn(database, "turn_2", 2);
    setNative(database, "turn_2", "native-turn-2");

    expect(
      database
        .prepare(
          "SELECT turn_id AS id, native_turn_id AS native FROM session_turns ORDER BY sequence",
        )
        .all(),
    ).toEqual([
      { id: "turn_1", native: JSON.parse("null") },
      { id: "turn_2", native: "native-turn-2" },
    ]);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("refuses an empty or oversized native turn ID", () => {
    const database = openAt(VERSION);
    insertTurn(database, "turn_1", 1);

    expect(() => setNative(database, "turn_1", "")).toThrow(/CHECK/u);
    expect(() => setNative(database, "turn_1", "x".repeat(257))).toThrow(
      /CHECK/u,
    );
  });
});
