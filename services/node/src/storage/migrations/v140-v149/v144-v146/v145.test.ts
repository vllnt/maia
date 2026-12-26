import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import { listPendingChildWakes } from "../../../../session/parent-wake/storage/index.js";
import {
  createSession,
  sessionCreateRequestDigest,
} from "../../../../session/storage/index.js";
import {
  seedSessionTestWorkspace,
  seedTriggersTableSql,
} from "../../../../testing/database/index.js";
import {
  addSessionBindingSequenceSql,
  dropSessionBindingSequenceSql,
} from "../../../../testing/seeds/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";
import { migrationOneHundredFiftyThreeSql } from "../../v150-v159/index.js";
import { migrationOneHundredFortyNineSql } from "../v147-v149/index.js";

vi.setConfig({ testTimeout: 15_000 });

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 145;
const now = "2026-12-07T10:00:00.000Z";

/** A store one below this migration with three real Sessions: a parent and two children. */
const openBelow = () => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, VERSION - 1, now);
  database.exec(
    seedTriggersTableSql +
      migrationOneHundredFortyNineSql +
      migrationOneHundredFiftyThreeSql +
      addSessionBindingSequenceSql,
  );
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  const create = (suffix: string) => {
    const parameters = {
      commandId: `command_v145_${suffix}`,
      expectedRevision: "0" as const,
      workspaceId: "workspace_01",
    };
    return createSession(
      database,
      {
        actorId: "actor_local_user",
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      now,
    ).session.id;
  };
  const sessions = { a: create("a"), b: create("b"), parent: create("parent") };
  database.exec(`
    DROP TABLE triggers;
    DROP TABLE session_background_marks;
    ALTER TABLE projects DROP COLUMN archived_at;
    ${dropSessionBindingSequenceSql}
  `);
  return { database, ...sessions };
};

const subscribe = (
  database: DatabaseSync,
  values: {
    readonly child: string;
    readonly parent: string;
    readonly state: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO subscriptions(subscription_id, revision,
        subscriber_session_id, target_type, target_id, topics_json, delivery,
        origin, state, created_at, updated_at)
      VALUES (?, 1, ?, 'session', ?, '["turn.settled","question","approval"]',
        'wake', 'default', ?, ?, ?)`,
    )
    .run(
      `subscription_default_${values.child}`,
      values.parent,
      values.child,
      values.state,
      now,
      now,
    );

const wake = (
  database: DatabaseSync,
  values: {
    readonly batchKey?: string;
    readonly child: string;
    readonly key: string;
    readonly outcome: string;
    readonly parent: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO subscription_wakes(wake_key, subscription_id, target_type,
        target_id, topic, reason, child_turn_id, child_session_id,
        parent_session_id, turn_state, outcome, batch_key, created_at,
        updated_at)
      VALUES (?, ?, 'session', ?, 'turn.settled', 'turn', ?, ?, ?,
        'completed', ?, NULLIF(?, ''), ?, ?)`,
    )
    .run(
      values.key,
      `subscription_default_${values.child}`,
      values.child,
      values.key,
      values.child,
      values.parent,
      values.outcome,
      values.batchKey ?? "",
      now,
      now,
    );

/** A parent with an active default subscription on `a`, a removed one on `b`, and two wakes of `a`: one in a batch, one coalesced. */
const seed = () => {
  const store = openBelow();
  const { a, b, database, parent } = store;
  subscribe(database, { child: a, parent, state: "active" });
  subscribe(database, { child: b, parent, state: "removed" });
  wake(database, {
    batchKey: "turn_a1",
    child: a,
    key: "turn_a1",
    outcome: "pending",
    parent,
  });
  wake(database, { child: a, key: "turn_a2", outcome: "coalesced", parent });
  return store;
};

describe(`migration ${String(VERSION)} session triggers`, () => {
  it("turns each default subscription into the parent's default trigger, armed or ended as it was", () => {
    const { a, b, database, parent } = seed();

    applyMigrations(database, VERSION, now);

    expect(
      database
        .prepare(
          `SELECT trigger_id AS id, session_id AS sessionId, source,
            target_key AS targetKey, target_json AS target, topics_json AS topics,
            delivery, origin, max_fires IS NULL AS noFireLimit,
            expires_at IS NULL AS noExpiry, state
          FROM triggers ORDER BY rowid`,
        )
        .all(),
    ).toEqual(
      [
        { child: a, state: "armed" },
        { child: b, state: "cancelled" },
      ].map(({ child, state }) => ({
        delivery: "queue",
        id: `trg_default_${child}`,
        noExpiry: 1,
        noFireLimit: 1,
        origin: "default",
        sessionId: parent,
        source: "session",
        state,
        target: JSON.stringify({ sessionId: child }),
        targetKey: child,
        topics: '["turn.settled","question","approval"]',
      })),
    );
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name IN ('subscriptions', 'subscription_wakes')",
        )
        .all(),
    ).toEqual([]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("keeps every wake as a fire with its place, outcome, batch and child detail", () => {
    const { a, database, parent } = seed();
    const before = database
      .prepare(
        `SELECT rowid AS rowId, wake_key AS key, outcome,
          COALESCE(batch_key, '') AS batchKey
        FROM subscription_wakes ORDER BY rowid`,
      )
      .all();

    applyMigrations(database, VERSION, now);

    const after = database
      .prepare(
        `SELECT rowid AS rowId, event_key AS key, outcome,
          COALESCE(batch_key, '') AS batchKey, trigger_id AS triggerId,
          session_id AS sessionId, topic, detail_json AS detail
        FROM trigger_fires ORDER BY rowid`,
      )
      .all();
    expect(
      after.map(({ batchKey, key, outcome, rowId }) => ({
        batchKey,
        key,
        outcome,
        rowId,
      })),
    ).toEqual(before);
    expect(
      after.map(({ detail, sessionId, topic, triggerId }) => ({
        detail: JSON.parse(String(detail)),
        sessionId,
        topic,
        triggerId,
      })),
    ).toEqual(
      ["turn_a1", "turn_a2"].map((turnId) => ({
        detail: {
          childSessionId: a,
          childTurnId: turnId,
          reason: "turn",
          turnState: "completed",
        },
        sessionId: parent,
        topic: "turn.settled",
        triggerId: `trg_default_${a}`,
      })),
    );
    database.close();
  });

  it("still delivers the batch a stopped Node left in flight", () => {
    const { a, database, parent } = seed();

    applyMigrations(database, VERSION, now);

    expect(listPendingChildWakes(database, 0)).toEqual([
      {
        batchKey: "turn_a1",
        parentSessionId: parent,
        rowId: 1,
        wakes: [
          {
            childSessionId: a,
            childTurnId: "turn_a1",
            reason: "turn",
            state: "completed",
          },
        ],
      },
    ]);
    database.close();
  });

  it("refuses a trigger outside its closed sets, and a person's trigger without a fire limit or an expiry", () => {
    const { a, database, parent } = seed();
    applyMigrations(database, VERSION, now);
    const insert = (values: Readonly<Record<string, number | string>>) => () =>
      database
        .prepare(
          `INSERT INTO triggers(trigger_id, session_id, source, target_key,
              topics_json, delivery, origin, created_by, max_fires, expires_at,
              state, created_at, updated_at)
            VALUES (:id, :session, 'session', :target, :topics, :delivery,
              :origin, 'actor_1', NULLIF(:maxFires, ''), NULLIF(:expiresAt, ''),
              :state, :now, :now)`,
        )
        .run({
          delivery: "queue",
          expiresAt: now,
          id: "trg_test",
          maxFires: 1,
          now,
          origin: "person",
          session: parent,
          state: "armed",
          target: a,
          topics: '["turn.settled"]',
          ...values,
        });
    const refused: readonly Readonly<Record<string, number | string>>[] = [
      { delivery: "email" },
      { origin: "explicit" },
      { state: "active" },
      { topics: "[]" },
      { maxFires: "" },
      { expiresAt: "" },
      { maxFires: 101 },
      { target: parent },
    ];
    refused.forEach((values) => {
      expect(insert(values)).toThrow(/constraint failed/u);
    });
    expect(insert({})).not.toThrow();
    database.close();
  });
});
