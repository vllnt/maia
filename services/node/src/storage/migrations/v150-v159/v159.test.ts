import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 159;
const now = "2026-12-19T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const running = (database: DatabaseSync) =>
  database
    .prepare("SELECT session_id AS id FROM journal_running_sessions")
    .all();

const markOf = (database: DatabaseSync) =>
  database
    .prepare("SELECT running_through AS mark FROM event_journal_meta")
    .all();

describe(`migration ${String(VERSION)} the Node's running Sessions`, () => {
  it("starts with no running Session at mark 0 and keeps the journal's epoch", () => {
    using database = openAt(VERSION - 1);
    const { epoch } =
      database.prepare("SELECT epoch FROM event_journal_meta").get() ?? {};
    expect(storageCompatibilityOf(database).verdict).toBe("migrates");
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
    expect(running(database)).toEqual([]);
    expect(markOf(database)).toEqual([{ mark: 0 }]);
    expect(
      database.prepare("SELECT epoch FROM event_journal_meta").get()?.epoch,
    ).toBe(epoch);
  });

  it("applies once: a second run at the same version changes nothing", () => {
    using database = openAt(VERSION);
    database
      .prepare("INSERT INTO journal_running_sessions(session_id) VALUES (?)")
      .run("session_1");
    database.prepare("UPDATE event_journal_meta SET running_through = 7").run();
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
    expect(running(database)).toEqual([{ id: "session_1" }]);
    expect(markOf(database)).toEqual([{ mark: 7 }]);
  });

  it("holds each Session once, with an ID, at a mark that is never negative", () => {
    using database = openAt(VERSION);
    const add = (id: string) =>
      database
        .prepare("INSERT INTO journal_running_sessions(session_id) VALUES (?)")
        .run(id);
    add("session_1");
    expect(() => add("session_1")).toThrow(/UNIQUE|PRIMARY KEY/u);
    expect(() => add("")).toThrow(/CHECK/u);
    expect(() =>
      database
        .prepare("UPDATE event_journal_meta SET running_through = -1")
        .run(),
    ).toThrow(/CHECK/u);
  });
});
