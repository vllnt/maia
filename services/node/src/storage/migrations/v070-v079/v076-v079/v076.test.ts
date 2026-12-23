import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-02T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const seedGuard = (database: DatabaseSync, projectId: string): void => {
  database
    .prepare(
      `INSERT INTO containers(container_id, name, revision, created_at, updated_at)
       VALUES ('container_01', 'Container', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
       VALUES (?, 'Project', 1, ?, ?, 'container_01')`,
    )
    .run(projectId, now, now);
  database
    .prepare(
      `INSERT INTO project_session_guards(
         project_id, max_depth, max_live_children, max_messages_per_minute,
         max_leases_per_session, updated_at
       ) VALUES (?, 2, 3, 30, 4, ?)`,
    )
    .run(projectId, now);
};

const grants = (database: DatabaseSync, projectId: string) =>
  database
    .prepare(
      `SELECT approval_coordinator AS coordinator
       FROM project_session_guards WHERE project_id = ?`,
    )
    .get(projectId);

describe("migration 76, the approval grants", () => {
  it("gives a guard set before the grants the behaviour it had: a coordinator answers nothing", () => {
    const database = openAt(75);
    seedGuard(database, "project_old");
    applyMigrations(database, 76, now);
    expect({ ...grants(database, "project_old") }).toEqual({
      coordinator: "none",
    });
    database.close();
  });

  it("refuses a level the protocol does not define", () => {
    const database = openAt(76);
    seedGuard(database, "project_new");
    expect(() =>
      database
        .prepare(
          "UPDATE project_session_guards SET approval_coordinator = 'everything' WHERE project_id = ?",
        )
        .run("project_new"),
    ).toThrow(/CHECK constraint/u);
    database
      .prepare(
        "UPDATE project_session_guards SET approval_coordinator = 'decide'",
      )
      .run();
    expect({ ...grants(database, "project_new") }).toEqual({
      coordinator: "decide",
    });
    database.close();
  });
});
