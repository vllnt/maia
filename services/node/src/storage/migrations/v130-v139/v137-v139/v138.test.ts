import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 138;
const now = "2026-12-05T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const itemId = (digit: string) => `inbox_${digit.repeat(32)}`;

/** An item's ID digit, kind, Session, title and text; an empty text stores NULL. */
type Row = readonly [string, string, string, string, string];

const insert = (
  database: DatabaseSync,
  [digit, kind, sessionId, title, markdown]: Row,
) =>
  database
    .prepare(
      `INSERT INTO inbox_items(item_id, principal_id, kind, state, session_id,
         secret_name, title, markdown, created_at, updated_at)
       VALUES (?, 'actor_local_user', ?, 'open', NULLIF(?, ''),
         CASE WHEN ? = 'secret_request' THEN 'deploy_key' END,
         NULLIF(?, ''), NULLIF(?, ''), ?, ?)`,
    )
    .run(itemId(digit), kind, sessionId, kind, title, markdown, now, now);

const SELECT_ITEMS =
  "SELECT item_id, kind, state, session_id, secret_name, created_at FROM inbox_items ORDER BY item_id";

describe(`migration ${String(VERSION)} must-read inbox items`, () => {
  it("keeps every item a v136 Node stores, with no title or text", () => {
    const database = migrated(VERSION - 1);
    database
      .prepare(
        `INSERT INTO inbox_items(item_id, principal_id, kind, state, session_id,
           secret_name, created_at, updated_at)
         VALUES (?, 'actor_local_user', 'secret_request', 'open', 'session_a',
           'deploy_key', ?, ?), (?, 'actor_local_user', 'goal_drift',
           'settled', 'session_b', NULL, ?, ?)`,
      )
      .run(itemId("1"), now, now, itemId("2"), now, now);
    const before = database.prepare(SELECT_ITEMS).all();
    applyMigrations(database, VERSION, now);
    expect(database.prepare(SELECT_ITEMS).all()).toEqual(before);
    expect(
      database
        .prepare(
          "SELECT count(*) AS n FROM inbox_items WHERE title IS NOT NULL OR markdown IS NOT NULL",
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  it("stores a must-read item with its Session, title and text, and no other kind with either", () => {
    const database = migrated(VERSION);
    expect(() =>
      insert(database, ["1", "must_read", "session_a", "Notes", "# Notes"]),
    ).not.toThrow();
    const refused: readonly Row[] = [
      ["2", "must_read", "", "Notes", "# Notes"],
      ["3", "must_read", "session_a", "", "# Notes"],
      ["4", "must_read", "session_a", "Notes", ""],
      ["5", "goal_drift", "session_a", "Notes", ""],
      ["6", "goal_drift", "session_a", "", "# Notes"],
      ["7", "must_read", "session_a", "x".repeat(121), "# Notes"],
      ["8", "must_read", "session_a", "Notes", "é".repeat(32_769)],
    ];
    refused.forEach((row) => {
      expect(() => insert(database, row)).toThrow(/CHECK constraint failed/u);
    });
  });
});
