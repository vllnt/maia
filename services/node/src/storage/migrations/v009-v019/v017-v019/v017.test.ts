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

const makeVersionSixteenDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 16, recordedAt);
  return database;
};

const tableExists = (database: DatabaseSync, name: string): boolean =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

describe("schema-v17 execution file read operation migration", () => {
  it("rolls an interrupted migration back to the complete v16 schema", () => {
    const database = makeVersionSixteenDatabase();
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 17) throw new Error("v17 migration interrupted");
        },
        appliedAt: recordedAt,
        database,
        targetVersion: 17,
      });
    }).toThrow(/v17 migration interrupted/u);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(16);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v16");
    expect(tableExists(database, "execution_active_operations")).toBe(false);
    expect(tableExists(database, "execution_file_read_operations")).toBe(false);
    database.close();
  });

  it("creates one cross-kind active-operation authority and bounded file rows", () => {
    const database = makeVersionSixteenDatabase();
    applyMigrations(database, 17, recordedAt);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(17);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v17");
    expect(tableExists(database, "execution_active_operations")).toBe(true);
    expect(tableExists(database, "execution_file_read_operations")).toBe(true);
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'index' AND name =
             'execution_file_read_operations_state_sequence'`,
        )
        .get(),
    ).toEqual({ name: "execution_file_read_operations_state_sequence" });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
