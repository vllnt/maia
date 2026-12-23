import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 144;
const now = "2026-12-06T22:00:00.000Z";
const nil = JSON.parse("null") as null;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const insertTurn = (database: DatabaseSync, id: string, sequence: number) =>
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, sequence, command_id,
        state, input_text, runtime_turn_id, response_text, revision,
        session_revision, created_at, updated_at)
        VALUES (?, 'session_1', ?, ?, 'completed', 'ask', ?, 'done', 1, 1, ?, ?)`,
    )
    .run(id, sequence, `command_${id}`, `runtime_${id}`, now, now);

const usage = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT turn_id AS id, harness, connection_id AS connectionId, model,
        reported_cost_usd AS cost, reported_session_cost_usd AS total
        FROM session_turns ORDER BY sequence`,
    )
    .all();

const record =
  (database: DatabaseSync, column: string, value: null | number | string) =>
  () =>
    database
      .prepare(
        `UPDATE session_turns SET ${column} = ? WHERE turn_id = 'turn_1'`,
      )
      .run(value);

describe(`migration v${String(VERSION)}`, () => {
  it("reads every turn from before it with no usage record, and takes one after", () => {
    const database = openAt(VERSION - 1);
    insertTurn(database, "turn_1", 1);
    applyMigrations(database, VERSION, now);
    expect(usage(database)).toEqual([
      {
        connectionId: nil,
        cost: nil,
        harness: nil,
        id: "turn_1",
        model: nil,
        total: nil,
      },
    ]);
    insertTurn(database, "turn_2", 2);
    database
      .prepare(
        `UPDATE session_turns SET harness = 'claude-code',
          connection_id = 'connection_1', model = 'claude-model',
          reported_cost_usd = 0.25, reported_session_cost_usd = 0.5
          WHERE turn_id = 'turn_2'`,
      )
      .run();
    expect(usage(database)[1]).toEqual({
      connectionId: "connection_1",
      cost: 0.25,
      harness: "claude-code",
      id: "turn_2",
      model: "claude-model",
      total: 0.5,
    });
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("refuses an empty or oversized value and a negative cost", () => {
    const database = openAt(VERSION);
    insertTurn(database, "turn_1", 1);
    expect(record(database, "harness", "")).toThrow(/CHECK/u);
    expect(record(database, "harness", "h".repeat(64))).toThrow(/CHECK/u);
    expect(record(database, "connection_id", "")).toThrow(/CHECK/u);
    expect(record(database, "model", "m".repeat(257))).toThrow(/CHECK/u);
    expect(record(database, "reported_cost_usd", -0.01)).toThrow(/CHECK/u);
    expect(record(database, "reported_cost_usd", 0)).not.toThrow();
    expect(record(database, "reported_session_cost_usd", -1)).toThrow(/CHECK/u);
  });

  it("orders completed turns by completion time for a usage read", () => {
    const database = openAt(VERSION);
    expect(
      database
        .prepare(
          `EXPLAIN QUERY PLAN SELECT count(*) FROM session_turns
            WHERE state = 'completed' AND updated_at >= ?`,
        )
        .all(now)
        .map((row) => String(row.detail)),
    ).toEqual([expect.stringContaining("session_turns_state_updated")]);
  });
});
