import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 125;
const now = "2026-12-04T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertWake = (database: DatabaseSync, node?: string) =>
  database
    .prepare(
      `INSERT INTO session_child_wakes(wake_key, reason, child_turn_id,
        child_session_id, ${node === undefined ? "" : "child_node, "}parent_session_id,
        turn_state, outcome, created_at, updated_at)
        VALUES ('turn_1', 'turn', 'turn_1', 'session_child',
          ${node === undefined ? "" : "?, "}'session_parent', 'completed', 'pending', ?, ?)`,
    )
    .run(...(node === undefined ? [now, now] : [node, now, now]));

describe(`migration v${String(VERSION)}`, () => {
  it("keeps every wake, and takes one of a child on another Node", () => {
    const database = openAt(VERSION - 1);
    database.exec("PRAGMA foreign_keys = OFF");
    insertWake(database);
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare(
          "SELECT wake_key AS key, child_node IS NULL AS local FROM session_child_wakes",
        )
        .all(),
    ).toEqual([{ key: "turn_1", local: 1 }]);
    const keys = database
      .prepare(
        `SELECT "from" AS "column", "table" FROM pragma_foreign_key_list('session_child_wakes') ORDER BY "from"`,
      )
      .all();
    expect(keys).toEqual([
      { column: "parent_session_id", table: "sessions" },
      { column: "wake_turn_id", table: "session_turns" },
    ]);
  });

  it("refuses a Node name `node register` would refuse, a detail past its bound or of a local child, and starts each linked child's cursor at 0", () => {
    const database = openAt(VERSION);
    database.exec("PRAGMA foreign_keys = OFF");
    expect(() => {
      insertWake(database, "Node B");
    }).toThrow(/CHECK/u);
    insertWake(database, "node-b");
    expect(() => {
      database.exec(
        `UPDATE session_child_wakes SET child_detail = '${"x".repeat(2049)}'`,
      );
    }).toThrow(/CHECK/u);
    database.exec("UPDATE session_child_wakes SET child_node = NULL");
    expect(() => {
      database.exec("UPDATE session_child_wakes SET child_detail = 'done'");
    }).toThrow(/CHECK/u);
    database.exec(
      `INSERT INTO session_remote_children(child_session_id, parent_session_id,
        node, state, linked_at, updated_at)
        VALUES ('session_child', 'session_parent', 'node-b', 'linked', '${now}', '${now}')`,
    );
    expect(
      database
        .prepare("SELECT wake_cursor AS cursor FROM session_remote_children")
        .all(),
    ).toEqual([{ cursor: "0" }]);
  });
});
