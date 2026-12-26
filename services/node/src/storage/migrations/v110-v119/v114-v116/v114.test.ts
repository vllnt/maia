import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 114;
const now = "2026-11-27T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

/** A v113 store with two Sessions, as a Node left it. */
const withSessions = (): DatabaseSync => {
  const database = migrated(VERSION - 1);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  ["session_a", "session_b"].forEach((sessionId) => {
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
      )
      .run(sessionId, now, now);
  });
  return database;
};

const raise =
  (database: DatabaseSync, values: string, raisedAt = now) =>
  () =>
    database
      .prepare(
        `INSERT INTO session_drift_states(session_id, kind, rule, holder_id, raised_at)
         VALUES (${values}, '${raisedAt}')`,
      )
      .run();

const SELECT_STATES = `SELECT session_id, kind, rule, holder_id, raised_at
  FROM session_drift_states ORDER BY session_id, kind`;

/** One open state of each rule a v113 Node raises, with its own holder and time. */
const OPEN = [
  ["'session_a', 'drift', 'D1', 'session_a'", "2026-11-27T09:10:00.000Z"],
  ["'session_a', 'stall', 'S1', 'session_a'", "2026-11-27T09:20:00.000Z"],
  ["'session_b', 'waiting', 'W1', 'session_a'", "2026-11-27T09:30:00.000Z"],
] as const;

describe(`migration ${String(VERSION)} (the silent-turn rule)`, () => {
  it("rebuilds a store with an open state of each rule and keeps every row", () => {
    const database = withSessions();
    OPEN.forEach(([values, raisedAt]) => {
      raise(database, values, raisedAt)();
    });
    const before = database.prepare(SELECT_STATES).all();
    expect(before.map(({ rule }) => rule)).toEqual(["D1", "S1", "W1"]);
    applyMigrations(database, VERSION, now);
    expect(database.prepare(SELECT_STATES).all()).toEqual(before);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("rebuilds a store with no open state, and leaves one table with its primary key alone", () => {
    const database = withSessions();
    applyMigrations(database, VERSION, now);
    expect(database.prepare(SELECT_STATES).all()).toEqual([]);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name LIKE 'session_drift_states%' ORDER BY name",
        )
        .all(),
    ).toEqual([{ name: "session_drift_states" }]);
    expect(
      database
        .prepare(
          "SELECT name FROM pragma_table_info('session_drift_states') WHERE pk > 0 ORDER BY pk",
        )
        .all()
        .map(({ name }) => name),
    ).toEqual(["session_id", "kind"]);
  });

  it("admits rule S2 and keeps the other constraints of the table", () => {
    const database = withSessions();
    expect(raise(database, "'session_a', 'stall', 'S2', 'session_a'")).toThrow(
      /CHECK/u,
    );
    applyMigrations(database, VERSION, now);
    expect(
      raise(database, "'session_a', 'stall', 'S2', 'session_a'"),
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
    expect(raise(database, "'session_c', 'drift', 'D1', 'session_a'")).toThrow(
      /FOREIGN KEY/u,
    );
    expect(raise(database, "'session_b', 'drift', 'D1', 'session_c'")).toThrow(
      /FOREIGN KEY/u,
    );
  });

  it("refuses to migrate a v114 store back to v113 and leaves it as it was", () => {
    const database = migrated(VERSION);
    expect(() => {
      applyMigrations(database, VERSION - 1, now);
    }).toThrow();
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });
});
