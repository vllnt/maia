import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-09-03T00:00:00.000Z";

describe("schema-v26 voice Pi relay lifecycle", () => {
  it("creates the strict bounded lifecycle table", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 26, recordedAt);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(26);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v26");
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'voice_pi_relays'",
        )
        .get(),
    ).toEqual({ name: "voice_pi_relays" });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
