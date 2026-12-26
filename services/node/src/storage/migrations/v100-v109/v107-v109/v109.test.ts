import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 109;
const now = "2026-11-26T10:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

/** A v108 store with a Session, its goal and a stream record, as a Node left it. */
const populated = (): DatabaseSync => {
  const database = migrated(VERSION - 1);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES ('session_a', 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      `INSERT INTO session_goals(session_id, revision, text, digest, set_at, updated_at,
         dod_json) VALUES ('session_a', 2, '<goal>', ?, ?, ?, '[]')`,
    )
    .run(digest, now, now);
  return database;
};

const raise = (database: DatabaseSync, values: string) => () =>
  database
    .prepare(
      `INSERT INTO session_drift_states(session_id, kind, rule, holder_id, raised_at)
       VALUES (${values}, '${now}')`,
    )
    .run();

describe(`migration ${String(VERSION)} (goal-drift states)`, () => {
  it("upgrades a populated v108 store and keeps its Sessions and goals", () => {
    const database = populated();
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare("SELECT session_id AS id, revision FROM session_goals")
        .all(),
    ).toEqual([{ id: "session_a", revision: 2 }]);
    expect(
      database.prepare("SELECT COUNT(*) AS n FROM session_drift_states").get(),
    ).toEqual({ n: 0 });
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("holds one state per Session and kind, with known kinds and rules and an existing Session", () => {
    const database = populated();
    applyMigrations(database, VERSION, now);
    expect(
      raise(database, "'session_a', 'stall', 'S1', 'session_a'"),
    ).not.toThrow();
    expect(
      raise(database, "'session_a', 'waiting', 'W1', 'session_a'"),
    ).not.toThrow();
    expect(raise(database, "'session_a', 'stall', 'S1', 'session_a'")).toThrow(
      /UNIQUE|PRIMARY/u,
    );
    expect(
      raise(database, "'session_a', 'off_goal', 'S1', 'session_a'"),
    ).toThrow(/CHECK/u);
    expect(raise(database, "'session_a', 'drift', 'X1', 'session_a'")).toThrow(
      /CHECK/u,
    );
    expect(raise(database, "'session_b', 'drift', 'D1', 'session_a'")).toThrow(
      /FOREIGN KEY/u,
    );
  });

  it("refuses to migrate a v109 store back to v108 and leaves it as it was", () => {
    const database = migrated(VERSION);
    expect(() => {
      applyMigrations(database, VERSION - 1, now);
    }).toThrow();
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name = 'session_drift_states'",
        )
        .get(),
    ).toEqual({ name: "session_drift_states" });
  });
});
