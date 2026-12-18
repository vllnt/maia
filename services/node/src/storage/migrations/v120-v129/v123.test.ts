import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { readSession } from "../../../session/storage/index.js";
import {
  claimNextQueuedTurn,
  failTurn,
  markTurnRunning,
  sendTurn,
  turnSendRequestDigest,
} from "../../../session/turn/storage/index.js";
import {
  seedSessionTestWorkspace,
  seedTriggersTableSql,
} from "../../../testing/database.js";
import {
  addSessionBindingSequenceSql,
  addSessionExecutorSettingsSql,
} from "../../../testing/legacy-session.js";
import { makeReadySession } from "../../../testing/ready-session.js";
import { applyMigrations, configureDatabase } from "../../schema/index.js";
import {
  migrationOneHundredFortyFourSql,
  migrationOneHundredFortyNineSql,
  migrationOneHundredFortyOneSql,
  migrationOneHundredFortySevenSql,
  migrationOneHundredFortySixSql,
  migrationOneHundredFortySql,
} from "../v140-v149/index.js";
import {
  migrationOneHundredFiftyEightSql,
  migrationOneHundredFiftyThreeSql,
} from "../v150-v159/index.js";

import { migrationOneHundredTwentyEightSql } from "./v128.js";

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

  it("upgrades real linked Session and turn rows with foreign keys on", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, VERSION - 1, now);
    // Today's Session code also reads later metadata; v123 leaves it alone.
    database.exec(migrationOneHundredTwentyEightSql);
    database.exec(addSessionExecutorSettingsSql);
    database.exec(migrationOneHundredFortySql);
    database.exec(migrationOneHundredFortyOneSql);
    database.exec(migrationOneHundredFortyFourSql);
    database.exec(migrationOneHundredFortySixSql);
    database.exec(migrationOneHundredFortySevenSql);
    database.exec(migrationOneHundredFortyNineSql);
    database.exec(seedTriggersTableSql);
    database.exec(migrationOneHundredFiftyThreeSql);
    database.exec(migrationOneHundredFiftyEightSql);
    database.exec(addSessionBindingSequenceSql);
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
    const parent = makeReadySession(database);
    const child = makeReadySession(database, "_child");
    const turnOf = (sessionId: string, index: number, end: boolean) => {
      const parameters = {
        commandId: `command_v123_${String(index)}`,
        expectedRevision: readSession(database, sessionId).revision,
        input: { text: "Work", type: "text" },
        sessionId,
      } as const;
      const { turn } = sendTurn(
        database,
        {
          actorId: "actor_local_user",
          parameters,
          requestDigest: turnSendRequestDigest(parameters),
        },
        now,
      );
      if (!end) return turn.id;
      claimNextQueuedTurn(database, sessionId, now);
      markTurnRunning(
        database,
        { runtimeTurnId: `runtime_v123_${String(index)}`, turnId: turn.id },
        now,
      );
      failTurn(
        database,
        { reason: "runtime_failed", state: "failed", turnId: turn.id },
        now,
      );
      return turn.id;
    };
    const ended = turnOf(child, 1, true);
    const wake = turnOf(parent, 2, false);
    expect(
      database
        .prepare("SELECT foreign_keys AS on_ FROM pragma_foreign_keys")
        .get(),
    ).toEqual({ on_: 1 });
    database
      .prepare(
        `INSERT INTO session_child_wakes(child_turn_id, child_session_id,
          parent_session_id, turn_state, outcome, wake_turn_id, created_at,
          updated_at) VALUES (?, ?, ?, 'failed', 'delivered', ?, ?, ?)`,
      )
      .run(ended, child, parent, wake, now, now);

    applyMigrations(database, VERSION, now);

    expect(
      database
        .prepare(
          `SELECT wake_key AS wakeKey, reason, child_session_id AS child,
            parent_session_id AS parent, wake_turn_id AS wakeTurnId
          FROM session_child_wakes`,
        )
        .all(),
    ).toEqual([
      { child, parent, reason: "turn", wakeKey: ended, wakeTurnId: wake },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
