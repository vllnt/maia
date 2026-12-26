import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 127;
const now = "2026-12-04T10:00:00.000Z";

/** A store at `version`, foreign keys off so a row needs no Session. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const tables = (database: DatabaseSync): readonly string[] =>
  database
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
    .all()
    .map((row) => String(row.name));

const insert = (database: DatabaseSync, skillsJson: string) => () =>
  database
    .prepare(
      `INSERT INTO session_synced_skills(session_id, skills_json, recorded_at)
       VALUES ('session_a', ?, ?)`,
    )
    .run(skillsJson, now);

describe(`migration ${String(VERSION)} session synced Skills`, () => {
  it("adds one row of a Session's synced Skills, valid JSON alone", () => {
    const database = openAt(VERSION - 1);
    expect(tables(database)).not.toContain("session_synced_skills");
    applyMigrations(database, VERSION, now);
    expect(tables(database)).toContain("session_synced_skills");
    expect(insert(database, "{ not json")).toThrow(/constraint failed/u);
    insert(database, '{"delivered":[],"skipped":[]}')();
    expect(insert(database, "{}")).toThrow(/constraint failed/u);
    database.close();
  });
});
