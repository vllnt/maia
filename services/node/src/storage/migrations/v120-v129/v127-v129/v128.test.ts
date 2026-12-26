import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 128;
const now = "2026-12-04T10:00:00.000Z";

/** A store at `version`, foreign keys off so a Session row needs no Workspace. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const columns = (database: DatabaseSync): readonly string[] =>
  database
    .prepare("SELECT name FROM pragma_table_info('sessions')")
    .all()
    .map((row) => String(row.name));

const insertSession = (database: DatabaseSync) =>
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
        runtime, profile, state, revision, created_at, updated_at)
      VALUES ('session_x', 'workspace_x', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
    )
    .run(now, now);

describe(`migration ${String(VERSION)} Session pins`, () => {
  it("had no pin column before it", () => {
    const database = openAt(VERSION - 1);
    expect(columns(database)).not.toContain("pinned_at");
    database.close();
  });

  it("leaves every earlier Session unpinned and keeps a pin time once set", () => {
    const database = openAt(VERSION - 1);
    insertSession(database);
    applyMigrations(database, VERSION, now);
    const read = () =>
      database.prepare("SELECT pinned_at AS pinnedAt FROM sessions").get()
        ?.pinnedAt;
    expect(read()).toBeNull();
    database
      .prepare("UPDATE sessions SET pinned_at = ? WHERE session_id = ?")
      .run(now, "session_x");
    expect(read()).toBe(now);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
    database.close();
  });
});
