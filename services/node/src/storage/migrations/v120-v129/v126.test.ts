import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import { openApproval } from "../../../approval/index.js";
import { readSession } from "../../../session/storage/index.js";
import {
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
  migrationOneHundredFortySql,
} from "../v140-v149/index.js";
import {
  migrationOneHundredFiftyEightSql,
  migrationOneHundredFiftyThreeSql,
} from "../v150-v159/index.js";

import { migrationOneHundredTwentyEightSql } from "./v128.js";

// A hang guard: each test migrates a fresh store through every migration,
// up to 1.5 s idle, as the schema migration tests do.
vi.setConfig({ testTimeout: 15_000 });

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 126;
const now = "2026-12-04T10:00:00.000Z";

/** A store one below this migration, with a Workspace for real Sessions; foreign keys stay on. */
const openBelow = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, VERSION - 1, now);
  // Today's Session code also reads later metadata; v126 leaves it alone.
  database.exec(migrationOneHundredTwentyEightSql);
  database.exec(addSessionExecutorSettingsSql);
  database.exec(migrationOneHundredFortySql);
  database.exec(migrationOneHundredFortyOneSql);
  database.exec(migrationOneHundredFortyFourSql);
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
  return database;
};

const linkChild = (database: DatabaseSync, child: string, parent: string) =>
  database
    .prepare(
      `INSERT INTO session_delegations(child_session_id, parent_session_id,
        bound_host_authority, created_at) VALUES (?, ?, 0, ?)`,
    )
    .run(child, parent, now);

let turnCount = 0;

/** A queued turn of `sessionId`; returns its ID. */
const queueTurn = (database: DatabaseSync, sessionId: string): string => {
  turnCount += 1;
  const parameters = {
    commandId: `command_v126_${String(turnCount)}`,
    expectedRevision: readSession(database, sessionId).revision,
    input: { text: "Work", type: "text" },
    sessionId,
  } as const;
  return sendTurn(
    database,
    {
      actorId: "actor_local_user",
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    now,
  ).turn.id;
};

const insertOldWake = (
  database: DatabaseSync,
  wake: {
    readonly approvalId?: string;
    readonly batchKey?: string;
    readonly child: string;
    readonly key: string;
    readonly outcome: string;
    readonly parent: string;
    readonly reason: string;
    readonly turnId?: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO session_child_wakes(wake_key, reason, child_turn_id,
        approval_id, child_session_id, parent_session_id, turn_state, outcome,
        batch_key, created_at, updated_at)
        VALUES (?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?, NULLIF(?, ''), ?,
          NULLIF(?, ''), ?, ?)`,
    )
    .run(
      wake.key,
      wake.reason,
      wake.turnId ?? "",
      wake.approvalId ?? "",
      wake.child,
      wake.parent,
      wake.reason === "turn" ? "completed" : "",
      wake.outcome,
      wake.batchKey ?? "",
      now,
      now,
    );

/**
 * An opted-in parent with two children, `a` with three wake rows (one in an
 * in-flight batch, one coalesced, one capped) and `b` with a pending
 * question, beside a parent that did not opt in and its child `c`.
 */
const seedOldWakes = (database: DatabaseSync) => {
  const parent = makeReadySession(database, "", { wakeOnChildSettle: true });
  const a = makeReadySession(database, "_a");
  const b = makeReadySession(database, "_b");
  const other = makeReadySession(database, "_other", {
    wakeOnChildSettle: false,
  });
  const c = makeReadySession(database, "_c");
  openApproval(
    database,
    {
      approvalId: "approval_v126",
      executor: "codex-cli",
      forSessionOffered: false,
      kind: "question",
      options: [
        { label: "main", optionId: "option_1" },
        { label: "next", optionId: "option_2" },
      ],
      sessionId: b,
      summary: "Which branch?",
      turnId: "turn_x",
      workspaceId: "workspace_01",
    },
    { expiresAt: "2026-12-04T11:00:00.000Z", now },
  );
  linkChild(database, a, parent);
  linkChild(database, b, parent);
  linkChild(database, c, other);
  const [a1, a2, a3] = [1, 2, 3].map(() => queueTurn(database, a));
  const turns = { a1: a1 ?? "", a2: a2 ?? "", a3: a3 ?? "" };
  insertOldWake(database, {
    batchKey: turns.a1,
    child: a,
    key: turns.a1,
    outcome: "pending",
    parent,
    reason: "turn",
    turnId: turns.a1,
  });
  insertOldWake(database, {
    approvalId: "approval_v126",
    child: b,
    key: "approval_v126",
    outcome: "pending",
    parent,
    reason: "question",
  });
  insertOldWake(database, {
    child: a,
    key: turns.a2,
    outcome: "coalesced",
    parent,
    reason: "turn",
    turnId: turns.a2,
  });
  insertOldWake(database, {
    child: a,
    key: turns.a3,
    outcome: "capped",
    parent,
    reason: "turn",
    turnId: turns.a3,
  });
  return { a, b, c, parent, turns };
};

describe(`migration ${String(VERSION)} event subscriptions`, () => {
  it("gives every child of an opted-in parent its default subscription, and none to another parent's child", () => {
    const database = openBelow();
    const { a, b, parent } = seedOldWakes(database);

    applyMigrations(database, VERSION, now);

    expect(
      database
        .prepare(
          `SELECT subscription_id AS id, revision,
            subscriber_session_id AS subscriber, target_type AS targetType,
            target_id AS targetId, topics_json AS topics, delivery, origin,
            state
          FROM subscriptions ORDER BY rowid`,
        )
        .all(),
    ).toEqual(
      [a, b].map((child) => ({
        delivery: "wake",
        id: `subscription_default_${child}`,
        origin: "default",
        revision: 1,
        state: "active",
        subscriber: parent,
        targetId: child,
        targetType: "session",
        topics: '["turn.settled","question","approval"]',
      })),
    );
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("keeps every wake row, its place, outcome and batch, under its child's subscription and topic", () => {
    const database = openBelow();
    const { a, b, turns } = seedOldWakes(database);
    const before = database
      .prepare(
        `SELECT rowid AS rowId, wake_key AS wakeKey, outcome,
          COALESCE(batch_key, '') AS batchKey
        FROM session_child_wakes ORDER BY rowid`,
      )
      .all();

    applyMigrations(database, VERSION, now);

    expect(
      database
        .prepare("SELECT name FROM sqlite_schema WHERE name = ?")
        .all("session_child_wakes"),
    ).toEqual([]);
    const after = database
      .prepare(
        `SELECT rowid AS rowId, wake_key AS wakeKey, outcome,
          COALESCE(batch_key, '') AS batchKey,
          subscription_id AS subscriptionId, target_type AS targetType,
          target_id AS targetId, topic
        FROM subscription_wakes ORDER BY rowid`,
      )
      .all();
    expect(
      after.map(({ batchKey, outcome, rowId, wakeKey }) => ({
        batchKey,
        outcome,
        rowId,
        wakeKey,
      })),
    ).toEqual(before);
    expect(
      after.map(({ subscriptionId, targetId, targetType, topic }) => ({
        subscriptionId,
        targetId,
        targetType,
        topic,
      })),
    ).toEqual([
      {
        subscriptionId: `subscription_default_${a}`,
        targetId: a,
        targetType: "session",
        topic: "turn.settled",
      },
      {
        subscriptionId: `subscription_default_${b}`,
        targetId: b,
        targetType: "session",
        topic: "question",
      },
      {
        subscriptionId: `subscription_default_${a}`,
        targetId: a,
        targetType: "session",
        topic: "turn.settled",
      },
      {
        subscriptionId: `subscription_default_${a}`,
        targetId: a,
        targetType: "session",
        topic: "turn.settled",
      },
    ]);
    expect(after[0]?.batchKey).toBe(turns.a1);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("subscribes an opted-in parent to its linked child on another Node, and keeps that child's wake with its Node and detail", () => {
    const database = openBelow();
    const { parent } = seedOldWakes(database);
    database
      .prepare(
        `INSERT INTO session_remote_children(child_session_id,
          parent_session_id, node, state, linked_at, updated_at)
          VALUES ('session_remote', ?, 'node-b', 'linked', ?, ?)`,
      )
      .run(parent, now, now);
    database
      .prepare(
        `INSERT INTO session_child_wakes(wake_key, reason, child_turn_id,
          child_session_id, child_node, child_detail, parent_session_id,
          turn_state, outcome, created_at, updated_at)
          VALUES ('turn_remote', 'turn', 'turn_remote', 'session_remote',
            'node-b', 'Done.', ?, 'completed', 'pending', ?, ?)`,
      )
      .run(parent, now, now);

    applyMigrations(database, VERSION, now);

    expect(
      database
        .prepare(
          `SELECT subscriber_session_id AS subscriber FROM subscriptions
          WHERE subscription_id = 'subscription_default_session_remote'`,
        )
        .all(),
    ).toEqual([{ subscriber: parent }]);
    expect(
      database
        .prepare(
          `SELECT subscription_id AS subscriptionId, child_node AS node,
            child_detail AS detail
          FROM subscription_wakes WHERE wake_key = 'turn_remote'`,
        )
        .all(),
    ).toEqual([
      {
        detail: "Done.",
        node: "node-b",
        subscriptionId: "subscription_default_session_remote",
      },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("refuses a subscription outside the closed sets and a wake whose topic does not match its reason", () => {
    const database = openBelow();
    const { a, parent, turns } = seedOldWakes(database);
    applyMigrations(database, VERSION, now);
    const subscribe =
      (values: {
        readonly delivery?: string;
        readonly subscriber?: string;
        readonly targetId?: string;
        readonly targetType?: string;
        readonly topics?: string;
      }) =>
      () =>
        database
          .prepare(
            `INSERT INTO subscriptions(subscription_id, revision,
            subscriber_session_id, target_type, target_id, topics_json,
            delivery, origin, state, created_at, updated_at)
            VALUES ('subscription_test', 1, ?, ?, ?, ?, ?, 'explicit',
              'active', ?, ?)`,
          )
          .run(
            values.subscriber ?? parent,
            values.targetType ?? "session",
            values.targetId ?? a,
            values.topics ?? '["turn.settled"]',
            values.delivery ?? "wake",
            now,
            now,
          );
    [
      { targetType: "all" },
      { targetId: "" },
      { topics: "[]" },
      { topics: '"turn.settled"' },
      { delivery: "email" },
      { subscriber: a, targetId: a },
    ].forEach((values) => {
      expect(subscribe(values)).toThrow(/constraint failed/u);
    });
    expect(subscribe({})).not.toThrow();
    expect(() =>
      database
        .prepare(
          `UPDATE subscription_wakes SET topic = 'question'
          WHERE wake_key = ?`,
        )
        .run(turns.a2),
    ).toThrow(/constraint failed/u);
    database.close();
  });
});
