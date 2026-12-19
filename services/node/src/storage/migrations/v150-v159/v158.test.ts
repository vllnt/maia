import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 158;
const now = "2026-12-19T10:00:00.000Z";
const hookId = `hook_${"a".repeat(32)}`;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const addHook = (database: DatabaseSync) => {
  database
    .prepare(
      `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at)
       VALUES (?, 'actor_local_user', '{}', 'active', 1, 'ev1.cursor', ?, ?)`,
    )
    .run(hookId, now, now);
};

const note = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      "INSERT INTO webhook_session_running(webhook_id, session_id) VALUES (?, ?)",
    )
    .run(hookId, sessionId);

const markOf = (database: DatabaseSync) =>
  database
    .prepare("SELECT running_through IS NULL AS unmarked, cursor FROM webhooks")
    .all();

describe(`migration ${String(VERSION)} webhook running notes`, () => {
  it("keeps every hook and its cursor, with no mark and no notes", () => {
    using database = openAt(VERSION - 1);
    addHook(database);
    expect(storageCompatibilityOf(database).verdict).toBe("migrates");
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
    expect(markOf(database)).toEqual([{ cursor: "ev1.cursor", unmarked: 1 }]);
    expect(
      database
        .prepare("SELECT count(*) AS n FROM webhook_session_running")
        .get(),
    ).toEqual({ n: 0 });
  });

  it("applies once: a second run at the same version changes nothing", () => {
    using database = openAt(VERSION);
    addHook(database);
    note(database, "session_1");
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database)).toMatchObject({
      schemaVersion: VERSION,
      verdict: "readable",
    });
    expect(markOf(database)).toEqual([{ cursor: "ev1.cursor", unmarked: 1 }]);
    expect(
      database
        .prepare("SELECT session_id AS id FROM webhook_session_running")
        .all(),
    ).toEqual([{ id: "session_1" }]);
  });

  it("holds one note per hook and Session, for a hook that exists", () => {
    using database = openAt(VERSION);
    addHook(database);
    note(database, "session_1");
    expect(() => note(database, "session_1")).toThrow(/UNIQUE|PRIMARY KEY/u);
    expect(() => note(database, "")).toThrow(/CHECK/u);
    expect(() =>
      database
        .prepare(
          "INSERT INTO webhook_session_running(webhook_id, session_id) VALUES ('hook_missing', 'session_2')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/u);
    expect(() =>
      database.prepare("UPDATE webhooks SET running_through = -1").run(),
    ).toThrow(/CHECK/u);
  });
});
