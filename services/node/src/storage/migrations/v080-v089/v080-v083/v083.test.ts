import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-03T10:00:00.000Z";

const columns = (database: DatabaseSync): readonly string[] =>
  database
    .prepare("PRAGMA table_info(session_turns)")
    .all()
    .map((column) => String(column.name));

describe("migration 83", () => {
  it("adds the nullable turn signal and leaves every stored turn without one", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 82, now);
    expect(columns(database)).not.toContain("signal");
    applyMigrations(database, 83, now);
    expect(columns(database)).toContain("signal");
    const column = database
      .prepare("PRAGMA table_info(session_turns)")
      .all()
      .find((entry) => entry.name === "signal");
    expect(column).toMatchObject({ notnull: 0, type: "TEXT" });
    expect(
      database
        .prepare(
          "SELECT count(*) AS n FROM session_turns WHERE signal IS NOT NULL",
        )
        .get(),
    ).toEqual({ n: 0 });
  });
});
