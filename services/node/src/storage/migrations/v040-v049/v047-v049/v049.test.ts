import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-02T10:00:00.000Z";

const open = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 49, now);
  return database;
};

describe("migration 49: session adoption", () => {
  it("keeps preview rows bounded to two kinds and two states", () => {
    const database = open();
    const insert = (kind: string, state: string) =>
      database
        .prepare(
          `INSERT INTO discovery_previews(preview_digest, kind, actor_id,
             command_id, preview_json, expires_at, state)
           VALUES (?, ?, 'actor', ?, '{}', ?, ?)`,
        )
        .run("a".repeat(64), kind, `command_${kind}`, now, state);
    expect(() => insert("hold", "open")).toThrow();
    expect(() => insert("adopt", "used")).toThrow();
    insert("adopt", "open");
    database.close();
  });

  it("creates the adoption claim table", () => {
    const database = open();
    const columns = database
      .prepare("SELECT name FROM pragma_table_info('session_adoptions')")
      .all()
      .map((row) => String(row.name));
    database.close();
    expect(columns).toEqual([
      "executor",
      "native_id",
      "session_id",
      "working_directory_origin",
      "command_id",
      "created_at",
    ]);
  });
});
