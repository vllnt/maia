import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 152;
const now = "2026-12-08T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

type Row = {
  readonly commandId?: string;
  readonly inputJson?: string;
  readonly method?: string;
  readonly targetJson?: string;
};

const insertClaim = (database: DatabaseSync, row: Row = {}) =>
  database
    .prepare(
      `INSERT INTO ship_claims(command_id, actor_id, method, request_digest,
         input_json, target_json, claimed_at)
       VALUES (?, 'actor_local_user', ?, 'digest', ?, ?, ?)`,
    )
    .run(
      row.commandId ?? "command_ship",
      row.method ?? "session.git.ship.confirm",
      row.inputJson ?? '{"commandId":"command_ship"}',
      row.targetJson ?? '{"base":"main"}',
      now,
    );

describe(`migration ${String(VERSION)} ship claims`, () => {
  it("adds the empty claim table to the previous store", () => {
    const database = migrated(VERSION - 1);
    applyMigrations(database, VERSION, now);
    expect(
      database.prepare("SELECT count(*) AS n FROM ship_claims").get(),
    ).toEqual({ n: 0 });
  });

  it("holds one claim per command for a ship or a merge, and nothing else", () => {
    const database = migrated(VERSION);
    insertClaim(database);
    insertClaim(database, {
      commandId: "command_merge",
      method: "pr.merge.confirm",
    });
    [
      {},
      { commandId: "command_other", method: "pr.link" },
      { commandId: "command_json", inputJson: "{" },
      { commandId: "command_target", targetJson: "[" },
      { commandId: "" },
    ].forEach((row) => {
      expect(() => insertClaim(database, row)).toThrow();
    });
  });
});
