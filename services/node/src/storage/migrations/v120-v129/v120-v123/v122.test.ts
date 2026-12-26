import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 122;
const now = "2026-12-01T10:00:00.000Z";

/** A store at `version`, foreign keys off so a wake row needs no Session or turn. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const columns = (database: DatabaseSync, table: string): readonly string[] =>
  database
    .prepare(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .map((row) => String(row.name));

type Wake = {
  readonly outcome: string;
  readonly parent?: string;
  readonly refusal?: string;
  readonly state?: string;
  readonly turn: string;
  readonly wakeTurn?: string;
};

const insertWake = (database: DatabaseSync, wake: Wake) => () =>
  database
    .prepare(
      `INSERT INTO session_child_wakes(child_turn_id, child_session_id,
        parent_session_id, turn_state, outcome, wake_turn_id, refusal_code,
        created_at, updated_at)
        VALUES (?, 'session_child', ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?)`,
    )
    .run(
      wake.turn,
      wake.parent ?? "session_parent",
      wake.state ?? "completed",
      wake.outcome,
      wake.wakeTurn ?? "",
      wake.refusal ?? "",
      now,
      now,
    );

describe(`migration ${String(VERSION)} parent wakes`, () => {
  it("had neither the opt-in nor the wake rows before it", () => {
    const database = openAt(VERSION - 1);
    expect(columns(database, "sessions")).not.toContain("wake_on_child_settle");
    expect(columns(database, "session_child_wakes")).toEqual([]);
    database.close();
  });

  it("adds the opt-in off for every Session and bounds it to 0 or 1", () => {
    const database = openAt(VERSION);
    expect(columns(database, "sessions")).toContain("wake_on_child_settle");
    expect(() =>
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
            runtime, profile, state, revision, created_at, updated_at,
            wake_on_child_settle)
          VALUES ('session_x', 'workspace_x', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?, 2)`,
        )
        .run(now, now),
    ).toThrow(/CHECK constraint failed/u);
    database.close();
  });

  it("keeps one row per child turn, its outcome matched by its turn or its refusal", () => {
    const database = openAt(VERSION);
    const admitted: readonly Wake[] = [
      { outcome: "pending", turn: "turn_1" },
      { outcome: "capped", state: "failed", turn: "turn_2" },
      { outcome: "delivered", turn: "turn_3", wakeTurn: "turn_wake_3" },
      { outcome: "refused", refusal: "session_paused", turn: "turn_4" },
    ];
    admitted.forEach((wake) => {
      expect(insertWake(database, wake)).not.toThrow();
    });
    const refused: readonly Wake[] = [
      { outcome: "pending", turn: "turn_1" },
      { outcome: "delivered", turn: "turn_5" },
      { outcome: "pending", turn: "turn_6", wakeTurn: "turn_wake_6" },
      { outcome: "refused", turn: "turn_7" },
      { outcome: "sent", turn: "turn_8" },
      { outcome: "pending", state: "queued", turn: "turn_9" },
      { outcome: "pending", parent: "session_child", turn: "turn_10" },
    ];
    refused.forEach((wake) => {
      expect(insertWake(database, wake)).toThrow(/constraint failed/u);
    });
    database.close();
  });
});
