import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-22T01:00:00.000Z";

const makeVersionTwentyOneDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 21, recordedAt);
  return database;
};

const tableExists = (database: DatabaseSync, name: string): boolean =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

describe("schema-v22 local safe-point relocation ledger", () => {
  it("rolls an interrupted migration back to v21", () => {
    const database = makeVersionTwentyOneDatabase();
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 22) throw new Error("v22 migration interrupted");
        },
        appliedAt: recordedAt,
        database,
        targetVersion: 22,
      });
    }).toThrow(/v22 migration interrupted/u);
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(21);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v21");
    expect(tableExists(database, "execution_relocation_operations")).toBe(
      false,
    );
    database.close();
  });

  it("adds relocation tables and allows a fence cutover update", () => {
    const database = makeVersionTwentyOneDatabase();
    applyMigrations(database, 22, recordedAt);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v22");
    expect(
      [
        "execution_relocation_operations",
        "execution_relocation_checkpoints",
      ].every((name) => tableExists(database, name)),
    ).toBe(true);
    expect(
      database
        .prepare(
          "SELECT count(*) AS count FROM execution_relocation_operations",
        )
        .get(),
    ).toEqual({ count: 0 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
