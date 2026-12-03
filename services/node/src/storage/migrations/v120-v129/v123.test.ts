import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 123;
const now = "2026-12-03T10:00:00.000Z";

/** A store at `version`, foreign keys off so a wake row needs no Session, turn or approval. */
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
  readonly approval?: string;
  readonly batch?: string;
  readonly key: string;
  readonly outcome: string;
  readonly reason: string;
  readonly state?: string;
  readonly turn?: string;
};

const insertWake = (database: DatabaseSync, wake: Wake) => () =>
  database
    .prepare(
      `INSERT INTO session_child_wakes(wake_key, reason, child_turn_id,
        approval_id, child_session_id, parent_session_id, turn_state, outcome,
        batch_key, created_at, updated_at)
        VALUES (?, ?, NULLIF(?, ''), NULLIF(?, ''), 'session_child',
          'session_parent', NULLIF(?, ''), ?, NULLIF(?, ''), ?, ?)`,
    )
    .run(
      wake.key,
      wake.reason,
      wake.turn ?? "",
      wake.approval ?? "",
      wake.state ?? "",
      wake.outcome,
      wake.batch ?? "",
      now,
      now,
    );

describe(`migration ${String(VERSION)} parent wakes for questions and approvals`, () => {
  it("keeps every earlier wake, in order, as a turn wake in its own batch", () => {
    const database = openAt(VERSION - 1);
    expect(columns(database, "session_child_wakes")).not.toContain("wake_key");
    const insert = database.prepare(
      `INSERT INTO session_child_wakes(child_turn_id, child_session_id,
        parent_session_id, turn_state, outcome, wake_turn_id, refusal_code,
        created_at, updated_at)
        VALUES (?, 'session_child', 'session_parent', ?, ?, NULLIF(?, ''),
          NULLIF(?, ''), ?, ?)`,
    );
    insert.run("turn_b", "completed", "pending", "", "", now, now);
    insert.run("turn_a", "failed", "delivered", "turn_wake", "", now, now);
    insert.run("turn_c", "interrupted", "capped", "", "", now, now);
    insert.run(
      "turn_d",
      "completed",
      "refused",
      "",
      "session_paused",
      now,
      now,
    );
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare(
          `SELECT rowid AS rowId, wake_key AS wakeKey, reason,
            child_turn_id AS childTurnId,
            COALESCE(approval_id, '') AS approvalId, turn_state AS state,
            outcome, COALESCE(batch_key, '') AS batchKey,
            COALESCE(wake_turn_id, '') AS wakeTurnId,
            COALESCE(refusal_code, '') AS refusalCode
          FROM session_child_wakes ORDER BY rowid`,
        )
        .all(),
    ).toEqual([
      {
        approvalId: "",
        batchKey: "turn_b",
        childTurnId: "turn_b",
        outcome: "pending",
        reason: "turn",
        refusalCode: "",
        rowId: 1,
        state: "completed",
        wakeKey: "turn_b",
        wakeTurnId: "",
      },
      {
        approvalId: "",
        batchKey: "turn_a",
        childTurnId: "turn_a",
        outcome: "delivered",
        reason: "turn",
        refusalCode: "",
        rowId: 2,
        state: "failed",
        wakeKey: "turn_a",
        wakeTurnId: "turn_wake",
      },
      {
        approvalId: "",
        batchKey: "",
        childTurnId: "turn_c",
        outcome: "capped",
        reason: "turn",
        refusalCode: "",
        rowId: 3,
        state: "interrupted",
        wakeKey: "turn_c",
        wakeTurnId: "",
      },
      {
        approvalId: "",
        batchKey: "turn_d",
        childTurnId: "turn_d",
        outcome: "refused",
        reason: "turn",
        refusalCode: "session_paused",
        rowId: 4,
        state: "completed",
        wakeKey: "turn_d",
        wakeTurnId: "",
      },
    ]);
    database.close();
  });

  it("keys a question or approval wake by its approval and refuses a row of mixed reason", () => {
    const database = openAt(VERSION);
    const admitted: readonly Wake[] = [
      {
        approval: "approval_1",
        key: "approval_1",
        outcome: "pending",
        reason: "question",
      },
      {
        approval: "approval_2",
        key: "approval_2",
        outcome: "coalesced",
        reason: "approval",
      },
      {
        key: "turn_1",
        outcome: "pending",
        reason: "turn",
        state: "completed",
        turn: "turn_1",
      },
    ];
    admitted.forEach((wake) => {
      expect(insertWake(database, wake)).not.toThrow();
    });
    const refused: readonly Wake[] = [
      {
        approval: "approval_1",
        key: "approval_1",
        outcome: "pending",
        reason: "question",
      },
      { key: "approval_3", outcome: "pending", reason: "question" },
      {
        approval: "approval_4",
        key: "approval_4",
        outcome: "pending",
        reason: "turn",
      },
      {
        approval: "approval_5",
        key: "approval_5",
        outcome: "pending",
        reason: "question",
        state: "completed",
      },
      {
        approval: "approval_6",
        key: "other",
        outcome: "pending",
        reason: "approval",
      },
      { key: "turn_2", outcome: "pending", reason: "turn", turn: "turn_2" },
      {
        batch: "turn_3",
        key: "turn_3",
        outcome: "coalesced",
        reason: "turn",
        state: "failed",
        turn: "turn_3",
      },
      {
        approval: "approval_7",
        key: "approval_7",
        outcome: "sent",
        reason: "approval",
      },
    ];
    refused.forEach((wake) => {
      expect(insertWake(database, wake)).toThrow(/constraint failed/u);
    });
    database.close();
  });
});
