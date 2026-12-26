import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 153;
const now = "2026-12-06T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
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
    using database = openAt(152);
    insertProject(database, "project_1");
    database
      .prepare(
        `INSERT INTO ship_claims
           (command_id, actor_id, method, request_digest, input_json, target_json, claimed_at)
         VALUES ('command_ship', 'actor_fixture', 'pr.merge.confirm',
           'digest_fixture', '{}', '{}', ?)`,
      )
      .run(now);
    expect(storageCompatibilityOf(database)).toEqual({
      schemaVersion: 152,
      verdict: "migrates",
    });

    applyMigrations(database, VERSION, now);

    expect(storageCompatibilityOf(database)).toEqual({
      schemaVersion: VERSION,
      verdict: "migrates",
    });
    expect(
      database.prepare("SELECT command_id AS commandId FROM ship_claims").all(),
    ).toEqual([{ commandId: "command_ship" }]);
    insertProject(database, "project_2");
    database
      .prepare("UPDATE projects SET archived_at = ? WHERE project_id = ?")
      .run(now, "project_2");
    expect(archivedAt(database)).toEqual([
      { archivedAt: nil, id: "project_1" },
      { archivedAt: now, id: "project_2" },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("refuses an empty archive time", () => {
    using database = openAt(VERSION);
    insertProject(database, "project_1");
    expect(() =>
      database.prepare("UPDATE projects SET archived_at = ''").run(),
    ).toThrow(/CHECK constraint failed/u);
  });
});
