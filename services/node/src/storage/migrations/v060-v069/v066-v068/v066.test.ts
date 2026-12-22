import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-28T10:00:00.000Z";
const later = "2026-10-28T10:02:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertPreview = (database: DatabaseSync, digit: string, method: string) =>
  database
    .prepare(
      `INSERT INTO remote_node_previews(proof_digest, actor_id, command_id,
         method, name, input_digest, expected_revision, plan_json, issued_at,
         expires_at)
       VALUES (?, 'actor_1', 'command_1', ?, 'lab-1', 'digest', 0, '{}', ?, ?)`,
    )
    .run(digit.repeat(64), method, now, later);

describe("migration 66: remote Node register previews", () => {
  it("keeps the open previews and admits a register confirmation", () => {
    const database = openAt(65);
    insertPreview(database, "a", "node.remote.install.confirm");
    expect(() => {
      insertPreview(database, "b", "node.remote.register.confirm");
    }).toThrow(/CHECK constraint failed/u);
    applyMigrations(database, 66, now);
    insertPreview(database, "b", "node.remote.register.confirm");
    expect(
      database
        .prepare(
          "SELECT method FROM remote_node_previews ORDER BY proof_digest",
        )
        .all(),
    ).toEqual([
      { method: "node.remote.install.confirm" },
      { method: "node.remote.register.confirm" },
    ]);
    expect(() => {
      insertPreview(database, "c", "node.remote.other.confirm");
    }).toThrow(/CHECK constraint failed/u);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE tbl_name = 'remote_node_previews' AND type = 'index' AND sql IS NOT NULL",
        )
        .all(),
    ).toEqual([{ name: "remote_node_previews_expiry" }]);
  });
});
