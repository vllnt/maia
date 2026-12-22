import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  // The column check is under test, not the connection match.
  database.exec("DROP TRIGGER session_executor_bindings_match_connection");
  return database;
};

const insertBinding = (
  database: DatabaseSync,
  sessionId: string,
  effort?: string,
) =>
  database
    .prepare(
      `INSERT INTO session_executor_bindings(session_id, executor,
         connection_id, created_at${effort === undefined ? "" : ", effort"})
       VALUES (?, 'codex-cli', 'connection_1', ?${effort === undefined ? "" : ", ?"})`,
    )
    .run(sessionId, now, ...(effort === undefined ? [] : [effort]));

const effortOf = (database: DatabaseSync, sessionId: string): unknown =>
  database
    .prepare(
      "SELECT effort FROM session_executor_bindings WHERE session_id = ?",
    )
    .get(sessionId)?.effort;

describe("migration 62: Session effort", () => {
  it("leaves a binding created before it on the vendor default", () => {
    const database = openAt(61);
    insertBinding(database, "session_before");
    applyMigrations(database, 62, now);
    expect(effortOf(database, "session_before")).toBeNull();
  });

  it("admits a lowercase word and refuses any other shape", () => {
    const database = openAt(62);
    insertBinding(database, "session_high", "high");
    expect(effortOf(database, "session_high")).toBe("high");
    ["", "High", "x".repeat(17), "ultra-1"].forEach((value, index) => {
      expect(() =>
        insertBinding(database, `session_bad_${String(index)}`, value),
      ).toThrow(/CHECK constraint failed/u);
    });
  });
});
