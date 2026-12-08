import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../schema/index.js";

describe("migration 149 ship claims", () => {
  it("holds one claim per command, of a ship or a merge, with a JSON target", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    const now = "2026-12-08T12:00:00.000Z";
    applyMigrations(database, 149, now);
    const insert = database.prepare(
      `INSERT INTO ship_claims(command_id, actor_id, method, request_digest,
       target_json, claimed_at) VALUES (?, 'actor_x', ?, ?, ?, ?)`,
    );
    insert.run("command_x", "pr.merge.confirm", "a".repeat(64), "{}", now);
    expect(() =>
      insert.run("command_x", "pr.merge.confirm", "a".repeat(64), "{}", now),
    ).toThrow(/UNIQUE constraint/u);
    expect(() =>
      insert.run("command_y", "session.create", "a".repeat(64), "{}", now),
    ).toThrow(/CHECK constraint/u);
    expect(() =>
      insert.run("command_y", "pr.merge.confirm", "a".repeat(64), "{", now),
    ).toThrow(/CHECK constraint/u);
    expect(() =>
      insert.run("command_y", "pr.merge.confirm", "short", "{}", now),
    ).toThrow(/CHECK constraint/u);
    database.close();
  });
});
