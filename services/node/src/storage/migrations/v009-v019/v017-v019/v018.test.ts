import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-20T00:00:00.000Z";

const makeVersionSeventeenDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 17, recordedAt);
  return database;
};

const tableExists = (database: DatabaseSync, name: string): boolean =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

describe("schema-v18 Session Invocation attachment migration", () => {
  it("rolls an interrupted migration back to v17", () => {
    const database = makeVersionSeventeenDatabase();
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 18) throw new Error("v18 migration interrupted");
        },
        appliedAt: recordedAt,
        database,
        targetVersion: 18,
      });
    }).toThrow(/v18 migration interrupted/u);
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(17);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v17");
    expect(tableExists(database, "invocation_session_attachments")).toBe(false);
    database.close();
  });

  it("creates the digest-only bounded attachment authority", () => {
    const database = makeVersionSeventeenDatabase();
    applyMigrations(database, 18, recordedAt);
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(18);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v18");
    expect(tableExists(database, "invocation_session_attachments")).toBe(true);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
