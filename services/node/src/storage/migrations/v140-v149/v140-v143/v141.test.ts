import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
} from "../../../schema/index.js";

it("adds an empty recovery schedule and retry lineage to an existing Node schema", () => {
  const database = new DatabaseSync(":memory:");
  const at = "2026-01-01T00:00:00.000Z";
  try {
    configureDatabase(database);
    applyMigrations(database, 140, at);
    applyMigrations(database, 141, at);
    applyMigrations(database, 141, at);
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(141);
    expect(
      database.prepare("SELECT * FROM session_usage_limits").all(),
    ).toEqual([]);
    expect(
      database
        .prepare(
          "SELECT name, dflt_value AS defaultValue FROM pragma_table_info('session_turns') WHERE name LIKE 'usage_limit_retry_%' ORDER BY name",
        )
        .all(),
    ).toEqual([
      { defaultValue: "0", name: "usage_limit_retry_count" },
      { defaultValue: "0", name: "usage_limit_retry_snoozed" },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    database.close();
  }
});
