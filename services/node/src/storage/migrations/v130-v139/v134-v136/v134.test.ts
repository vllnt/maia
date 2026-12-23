import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 134;
const now = "2026-12-04T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertGuard = (database: DatabaseSync, projectId: string) =>
  database
    .prepare(
      `INSERT INTO project_session_guards(project_id, max_depth, max_live_children,
         max_messages_per_minute, max_leases_per_session, approval_coordinator, updated_at)
       VALUES (?, 2, 8, 60, 8, 'answer', ?)`,
    )
    .run(projectId, now);

const ROWS =
  "SELECT project_id AS id, max_depth AS depth, approval_coordinator AS grant_, updated_at AS at FROM project_session_guards ORDER BY project_id";

describe(`migration ${String(VERSION)} (Project guard browser network)`, () => {
  it("keeps every guard and gives each the public network", () => {
    const database = migrated(VERSION - 1);
    database.exec("PRAGMA foreign_keys = OFF");
    insertGuard(database, "project_a");
    insertGuard(database, "project_b");
    const before = database.prepare(ROWS).all();
    applyMigrations(database, VERSION, now);
    expect(database.prepare(ROWS).all()).toEqual(before);
    expect(
      database
        .prepare(
          "SELECT DISTINCT browser_network AS network FROM project_session_guards",
        )
        .all(),
    ).toEqual([{ network: "public" }]);
  });

  it("takes private and refuses any other network", () => {
    const database = migrated(VERSION);
    database.exec("PRAGMA foreign_keys = OFF");
    insertGuard(database, "project_a");
    const set = (network: string) => () =>
      database
        .prepare("UPDATE project_session_guards SET browser_network = ?")
        .run(network);
    expect(set("private")).not.toThrow();
    expect(set("all")).toThrow(/CHECK constraint failed/u);
  });
});
