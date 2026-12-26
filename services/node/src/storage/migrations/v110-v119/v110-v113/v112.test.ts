import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 112;
const now = "2026-11-27T10:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const GOALS = [
  ["session_a", "active"],
  ["session_b", "paused"],
] as const;

/** The store one version back, with an active goal and one paused through `goal.transition`. */
const populated = (): DatabaseSync => {
  const database = migrated(VERSION - 1);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  GOALS.forEach(([sessionId, state]) => {
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
      )
      .run(sessionId, now, now);
    database
      .prepare(
        `INSERT INTO session_goals(session_id, revision, text, digest, set_at, updated_at,
           dod_json, state) VALUES (?, 3, '<goal>', ?, ?, ?, '[]', ?)`,
      )
      .run(sessionId, digest, now, now, state);
  });
  return database;
};

const GOAL_ROWS =
  "SELECT session_id AS id, revision, state, updated_at AS at FROM session_goals ORDER BY session_id";

const mark = (database: DatabaseSync, sessionId: string, by: string) => () =>
  database
    .prepare("UPDATE session_goals SET paused_by = ? WHERE session_id = ?")
    .run(by, sessionId);

describe(`migration ${String(VERSION)} (session pause marker)`, () => {
  it("upgrades a populated store, keeps every goal and marks none of them", () => {
    const database = populated();
    const before = database.prepare(GOAL_ROWS).all();
    applyMigrations(database, VERSION, now);
    expect(database.prepare(GOAL_ROWS).all()).toEqual(before);
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS n FROM session_goals WHERE paused_by IS NOT NULL",
        )
        .get(),
    ).toEqual({ n: 0 });
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("holds a marker on a paused goal alone and drops none while it stays paused", () => {
    const database = populated();
    applyMigrations(database, VERSION, now);
    expect(mark(database, "session_b", "command_pause")).not.toThrow();
    expect(mark(database, "session_a", "command_pause")).toThrow(/CHECK/u);
    expect(mark(database, "session_b", "")).toThrow(/CHECK/u);
    expect(() =>
      database
        .prepare(
          "UPDATE session_goals SET state = 'active' WHERE session_id = 'session_b'",
        )
        .run(),
    ).toThrow(/CHECK/u);
  });

  it("refuses to migrate back one version and leaves the store as it was", () => {
    const database = migrated(VERSION);
    expect(() => {
      applyMigrations(database, VERSION - 1, now);
    }).toThrow();
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });
});
