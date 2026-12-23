import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { insertSession } from "../../../../testing/port-lease-database.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-03T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

describe("migration v079 (Session labels)", () => {
  it("leaves existing Sessions without labels", () => {
    const database = openAt(78);
    insertSession(database, "session_old");
    applyMigrations(database, 79, now);
    const rows = database
      .prepare("SELECT labels_json AS labels FROM sessions")
      .all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.labels).toBeNull();
    database.close();
  });

  it("accepts a JSON object and refuses any other value", () => {
    const database = openAt(79);
    insertSession(database, "session_new");
    const write = (value: string) =>
      database
        .prepare("UPDATE sessions SET labels_json = ? WHERE session_id = ?")
        .run(value, "session_new");
    expect(() => write('{"owner":"ci-bot"}')).not.toThrow();
    expect(() => write("[1]")).toThrow();
    expect(() => write("not json")).toThrow();
    database.close();
  });
});
