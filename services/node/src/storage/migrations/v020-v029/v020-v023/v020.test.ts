import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-21T00:00:00.000Z";

const makeVersionNineteenDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 19, recordedAt);
  return database;
};

const tableExists = (database: DatabaseSync, name: string): boolean =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

describe("schema-v20 initial execution placement migration", () => {
  it("rolls an interrupted migration back to v19", () => {
    const database = makeVersionNineteenDatabase();
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 20) throw new Error("v20 migration interrupted");
        },
        appliedAt: recordedAt,
        database,
        targetVersion: 20,
      });
    }).toThrow(/v20 migration interrupted/u);
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(19);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v19");
    expect(tableExists(database, "execution_placements")).toBe(false);
    database.close();
  });

  it("adds an empty immutable placement ledger without backfill", () => {
    const database = makeVersionNineteenDatabase();
    database.exec(`
      INSERT INTO projects(project_id, name, revision, created_at, updated_at)
      VALUES ('project_20', 'Twenty', 1, '${recordedAt}', '${recordedAt}');
      INSERT INTO workspaces(
        workspace_id, project_id, name, kind, state, revision, created_at, updated_at
      ) VALUES (
        'workspace_20', 'project_20', 'main', 'local-main', 'ready', 1,
        '${recordedAt}', '${recordedAt}'
      );
      INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (
        'session_20', 'workspace_20', 1, 'codex', 'codex', 'idle', 1,
        '${recordedAt}', '${recordedAt}'
      );
    `);
    applyMigrations(database, 20, recordedAt);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v20");
    expect(tableExists(database, "execution_placements")).toBe(true);
    expect(
      database
        .prepare("SELECT count(*) AS count FROM execution_placements")
        .get(),
    ).toEqual({ count: 0 });
    expect(
      database.prepare("SELECT count(*) AS count FROM sessions").get(),
    ).toEqual({ count: 1 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
