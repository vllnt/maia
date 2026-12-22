import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const insertSession = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
         runtime, profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_1', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
    )
    .run(sessionId, now, now);

const title = (database: DatabaseSync, sessionId: string): unknown =>
  database
    .prepare("SELECT title FROM sessions WHERE session_id = ?")
    .get(sessionId)?.title;

describe("migration 58: Session titles", () => {
  it("leaves a Session created before it untitled", () => {
    const database = openAt(57);
    insertSession(database, "session_before");
    applyMigrations(database, 58, now);
    expect(title(database, "session_before")).toBeNull();
  });

  it("admits a bounded one-line title without surrounding spaces", () => {
    const database = openAt(58);
    insertSession(database, "session_1");
    const rename = (value: string) =>
      database
        .prepare("UPDATE sessions SET title = ? WHERE session_id = 'session_1'")
        .run(value);
    rename("Fix the build");
    expect(title(database, "session_1")).toBe("Fix the build");
    rename("é".repeat(80));
    expect(() => rename("")).toThrow(/CHECK constraint failed/u);
    expect(() => rename(" padded")).toThrow(/CHECK constraint failed/u);
    expect(() => rename("two\nlines")).toThrow(/CHECK constraint failed/u);
    expect(() => rename("x".repeat(81))).toThrow(/CHECK constraint failed/u);
  });
});
