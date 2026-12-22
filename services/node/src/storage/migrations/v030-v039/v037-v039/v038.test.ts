import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-29T10:00:00.000Z";

describe("migration 38: vendor executor connections", () => {
  it("keeps a connection forever and advances its revision by one", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 38, at);
    database
      .prepare(
        `INSERT INTO connections(connection_id, name, executor,
           config_root_kind, config_root_path, state, max_concurrent_sessions,
           revision, created_at, updated_at)
         VALUES ('connection_01', 'work', 'codex-cli', 'system-default', NULL,
           'enabled', 1, 1, ?, ?)`,
      )
      .run(at, at);
    expect(() => {
      database.exec(
        "DELETE FROM connections WHERE connection_id = 'connection_01'",
      );
    }).toThrow(/never deleted/u);
    expect(() => {
      database.exec(
        "UPDATE connections SET revision = 3 WHERE connection_id = 'connection_01'",
      );
    }).toThrow(/advance by one/u);
    database.exec(
      "UPDATE connections SET revision = 2, state = 'disabled' WHERE connection_id = 'connection_01'",
    );
    expect(
      database.prepare("SELECT state, revision FROM connections").all(),
    ).toEqual([{ revision: 2, state: "disabled" }]);
    database.close();
  });
});
