import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 135;
const now = "2026-12-05T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertIntent = (database: DatabaseSync, commandId: string) =>
  database
    .prepare(
      `INSERT INTO secret_use_intents(command_id, actor_id, reference_digest,
         session_id, name, origin, method, started_at)
       VALUES (?, 'actor_1', 'use_digest', 'session_1', 'deploy_key',
         'https://api.example.com', 'GET', ?)`,
    )
    .run(commandId, now);

describe(`migration ${String(VERSION)} (secret use intents)`, () => {
  it("adds an empty intent table", () => {
    const database = migrated(VERSION - 1);
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare("SELECT COUNT(*) AS count FROM secret_use_intents")
        .get(),
    ).toEqual({ count: 0 });
  });

  it("keeps one intent per command and refuses an empty command", () => {
    const database = migrated(VERSION);
    insertIntent(database, "command_1");
    expect(() => insertIntent(database, "command_1")).toThrow(/UNIQUE/u);
    expect(() => insertIntent(database, "")).toThrow(/CHECK constraint/u);
  });
});
