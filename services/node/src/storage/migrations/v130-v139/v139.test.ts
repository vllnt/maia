import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 140;
const now = "2026-12-06T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO containers(container_id, name, revision, created_at, updated_at)
       VALUES ('container_x', 'Workspace', 1, ?, ?)`,
    )
    .run(now, now);
  return database;
};

const insertProject = (database: DatabaseSync, id: string) =>
  database
    .prepare(
      `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
       VALUES (?, 'Project', 1, ?, ?, 'container_x')`,
    )
    .run(id, now, now);

const archivedAt = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT project_id AS id, archived_at AS archivedAt FROM projects ORDER BY sequence",
    )
    .all();

const nil = JSON.parse("null") as null;

describe(`migration ${String(VERSION)} Project archive`, () => {
  it("keeps every Project active and takes an archive time later", () => {
    const database = openAt(VERSION - 1);
    insertProject(database, "project_1");
    applyMigrations(database, VERSION, now);
    insertProject(database, "project_2");
    database
      .prepare("UPDATE projects SET archived_at = ? WHERE project_id = ?")
      .run(now, "project_2");
    expect(archivedAt(database)).toEqual([
      { archivedAt: nil, id: "project_1" },
      { archivedAt: now, id: "project_2" },
    ]);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("refuses an empty archive time", () => {
    const database = openAt(VERSION);
    insertProject(database, "project_1");
    expect(() =>
      database.prepare("UPDATE projects SET archived_at = ''").run(),
    ).toThrow(/CHECK constraint failed/u);
  });
});
