import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../schema/index.js";

/** This migration's number; the schema it upgrades is the one main ends at. */
const VERSION = 158;
const PREVIOUS = 157;
const now = "2026-12-18T10:00:00.000Z";

/** A store at `version`, foreign keys off so a Session row needs no Workspace. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

/** A Session row written with the columns the previous release writes. */
const insertSession = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
        runtime, profile, state, revision, created_at, updated_at)
      VALUES (?, 'workspace_x', 1, 'pi', 'pi-rpc', 'running', 3, ?, ?)`,
    )
    .run(sessionId, now, now);

const fences = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT session_id AS id, switch_fence AS fence FROM sessions ORDER BY session_id",
    )
    .all();

const nil = JSON.parse("null") as null;

describe(`migration ${String(VERSION)} Session switch fence`, () => {
  it("upgrades a store at the previous schema with no fence held", () => {
    const database = openAt(PREVIOUS);
    insertSession(database, "session_a");
    expect(storageCompatibilityOf(database).verdict).toBe("migrates");

    applyMigrations(database, VERSION, now);

    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
    expect(fences(database)).toEqual([{ fence: nil, id: "session_a" }]);
  });

  it("holds one switch's command ID, and refuses an empty one", () => {
    const database = openAt(VERSION);
    insertSession(database, "session_a");
    const hold = (fence: string | typeof nil) => () =>
      database.prepare("UPDATE sessions SET switch_fence = ?").run(fence);

    expect(hold("cmd_switch")).not.toThrow();
    expect(fences(database)).toEqual([
      { fence: "cmd_switch", id: "session_a" },
    ]);
    expect(hold(nil)).not.toThrow();
    expect(hold("")).toThrow(/CHECK constraint failed/u);
  });

  it("stays readable to the previous release's writes and reads, which see a newer store to restore from", () => {
    const database = openAt(VERSION);

    insertSession(database, "session_b");

    expect(
      database
        .prepare(
          "SELECT session_id AS id, state, revision FROM sessions WHERE session_id = 'session_b'",
        )
        .get(),
    ).toEqual({ id: "session_b", revision: 3, state: "running" });
    expect(fences(database)).toEqual([{ fence: nil, id: "session_b" }]);
    expect(storageCompatibilityOf(database, PREVIOUS)).toEqual({
      schemaVersion: VERSION,
      verdict: "newer",
    });
  });
});
