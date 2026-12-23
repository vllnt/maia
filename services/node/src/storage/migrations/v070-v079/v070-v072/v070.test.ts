import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-31T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const insertSession = (
  database: DatabaseSync,
  sessionId: string,
  startDirectory = "",
) =>
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
         runtime, profile, state, revision, created_at, updated_at, start_directory)
       VALUES (?, 'workspace_1', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?, NULLIF(?, ''))`,
    )
    .run(sessionId, now, now, startDirectory);

const startDirectory = (database: DatabaseSync, sessionId: string): unknown =>
  database
    .prepare("SELECT start_directory FROM sessions WHERE session_id = ?")
    .get(sessionId)?.start_directory;

describe("migration 70: Session start directories", () => {
  it("starts a Session created before it at the root", () => {
    const database = openAt(69);
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
           runtime, profile, state, revision, created_at, updated_at)
         VALUES ('session_before', 'workspace_1', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
      )
      .run(now, now);
    applyMigrations(database, 70, now);
    expect(startDirectory(database, "session_before")).toBeNull();
  });

  it("admits a bounded path and refuses an empty or NUL one", () => {
    const database = openAt(70);
    insertSession(database, "session_1", "packages/sdk");
    expect(startDirectory(database, "session_1")).toBe("packages/sdk");
    expect(() => insertSession(database, "session_3", "a\u0000b")).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() =>
      insertSession(database, "session_4", "x".repeat(4097)),
    ).toThrow(/CHECK constraint failed/u);
  });
});
