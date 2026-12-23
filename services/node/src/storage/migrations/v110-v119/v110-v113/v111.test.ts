import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 111;
const now = "2026-11-27T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const itemId = (digit: string) => `inbox_${digit.repeat(32)}`;

/** One item of every kind a v110 Node stores, in each state, with its own times; an empty text stores NULL. */
const ITEMS = [
  ["1", "approval", "open", "approval_1", "session_a", "turn_1", "", ""],
  ["2", "question", "settled", "approval_2", "session_a", "turn_2", "", ""],
  ["3", "confirmation", "open", "", "", "", "", ""],
  ["4", "failed_turn", "settled", "", "session_a", "turn_3", "", ""],
  [
    "5",
    "finished_session",
    "snoozed",
    "",
    "session_b",
    "turn_4",
    "",
    "2026-11-28T10:00:00.000Z",
  ],
  ["6", "secret_request", "open", "", "session_b", "", "deploy_key", ""],
] as const;

const SELECT_ITEMS = `SELECT item_id, principal_id, kind, state, approval_id,
    session_id, turn_id, secret_name, snoozed_until, created_at, updated_at
  FROM inbox_items ORDER BY item_id`;

const populated = (): DatabaseSync => {
  const database = migrated(VERSION - 1);
  ITEMS.forEach(
    (
      [digit, kind, state, approvalId, sessionId, turnId, secret, snoozed],
      index,
    ) => {
      database
        .prepare(
          `INSERT INTO inbox_items(item_id, principal_id, kind, state, approval_id,
             session_id, turn_id, secret_name, snoozed_until, created_at, updated_at)
           VALUES (?, 'actor_local_user', ?, ?, NULLIF(?, ''), NULLIF(?, ''),
             NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?, ?)`,
        )
        .run(
          itemId(digit),
          kind,
          state,
          approvalId,
          sessionId,
          turnId,
          secret,
          snoozed,
          `2026-11-2${String(index)}T09:00:00.000Z`,
          `2026-11-2${String(index)}T09:30:00.000Z`,
        );
    },
  );
  return database;
};

const post = (database: DatabaseSync, values: string) => () =>
  database
    .prepare(
      `INSERT INTO inbox_items(item_id, principal_id, kind, state, session_id,
         created_at, updated_at) VALUES (${values}, '${now}', '${now}')`,
    )
    .run();

describe(`migration ${String(VERSION)} (goal-drift inbox items)`, () => {
  it("rebuilds a populated inbox and keeps every item of every kind with its ids, state and times", () => {
    const database = populated();
    const before = database.prepare(SELECT_ITEMS).all();
    expect(before.map((row) => row.kind)).toEqual(
      ITEMS.map(([, kind]) => kind),
    );
    applyMigrations(database, VERSION, now);
    expect(database.prepare(SELECT_ITEMS).all()).toEqual(before);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'inbox_items' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all()
        .map(({ name }) => name),
    ).toEqual([
      "inbox_items_by_approval",
      "inbox_items_by_principal",
      "inbox_items_by_turn",
      "inbox_items_open_goal_drift",
      "inbox_items_secret_requests_open",
    ]);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("holds a goal_drift item that names its Session, one unsettled per Session", () => {
    const database = populated();
    applyMigrations(database, VERSION, now);
    const drift = (digit: string, state: string, session: string) =>
      post(
        database,
        `'${itemId(digit)}', 'actor_local_user', 'goal_drift', '${state}', ${session}`,
      );
    expect(drift("7", "settled", "'session_a'")).not.toThrow();
    expect(drift("8", "open", "'session_a'")).not.toThrow();
    expect(drift("9", "open", "'session_b'")).not.toThrow();
    expect(drift("a", "open", "'session_a'")).toThrow(/UNIQUE/u);
    expect(drift("b", "open", "NULL")).toThrow(/CHECK/u);
    expect(
      post(
        database,
        `'${itemId("c")}', 'actor_local_user', 'off_goal', 'open', 'session_a'`,
      ),
    ).toThrow(/CHECK/u);
  });

  it("refuses to migrate a v111 store back to v110 and leaves it as it was", () => {
    const database = migrated(VERSION);
    expect(() => {
      applyMigrations(database, VERSION - 1, now);
    }).toThrow();
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });
});
