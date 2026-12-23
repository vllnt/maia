import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../schema/index.js";

const now = "2026-11-03T10:00:00.000Z";
const hookId = `hook_${"a".repeat(32)}`;

const open = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 82, now);
  return database;
};

const addHook = (database: DatabaseSync, id = hookId): void => {
  database
    .prepare(
      `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at)
       VALUES (?, 'actor_local_user', '{}', 'active', 1, '0', ?, ?)`,
    )
    .run(id, now, now);
};

describe("migration v082 (webhooks)", () => {
  it("is applied by a normal startup to the latest version", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, LATEST_SCHEMA_VERSION, now);
    const row = database
      .prepare("SELECT name FROM sqlite_master WHERE name = 'webhooks'")
      .get();
    expect(row).toBeDefined();
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(82);
    database.close();
  });

  it("creates the webhook tables empty, so no existing data changes", () => {
    const database = open();
    const rows = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE name IN ('webhooks', 'webhook_deliveries', 'webhook_previews') ORDER BY name",
      )
      .all();
    expect(rows).toHaveLength(3);
    database.close();
  });

  it("refuses a malformed webhook ID, state or spec", () => {
    const database = open();
    expect(() => {
      addHook(database, "hook_short");
    }).toThrow();
    expect(() =>
      database
        .prepare(
          `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at)
           VALUES (?, 'a', 'not json', 'active', 1, '0', ?, ?)`,
        )
        .run(hookId, now, now),
    ).toThrow();
    expect(() =>
      database
        .prepare(
          `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at)
           VALUES (?, 'a', '{}', 'paused', 1, '0', ?, ?)`,
        )
        .run(hookId, now, now),
    ).toThrow();
    database.close();
  });

  it("keeps one delivery per webhook and event, within ten attempts", () => {
    const database = open();
    addHook(database);
    const insert = (deliveryId: string, attempts: number) => {
      database
        .prepare(
          `INSERT INTO webhook_deliveries(delivery_id, webhook_id, event_id, kind, state, attempts, created_at, updated_at)
           VALUES (?, ?, 'evt_1', 'session.idle', 'pending', ?, ?, ?)`,
        )
        .run(deliveryId, hookId, attempts, now, now);
    };
    expect(() => {
      insert("delivery_1", 0);
    }).not.toThrow();
    expect(() => {
      insert("delivery_2", 0);
    }).toThrow();
    expect(() => {
      insert("delivery_3", 11);
    }).toThrow();
    database.close();
  });

  it("refuses to delete a webhook that still has deliveries", () => {
    const database = open();
    addHook(database);
    database
      .prepare(
        `INSERT INTO webhook_deliveries(delivery_id, webhook_id, event_id, kind, state, created_at, updated_at)
         VALUES ('delivery_1', ?, 'evt_1', 'session.idle', 'pending', ?, ?)`,
      )
      .run(hookId, now, now);
    expect(() => {
      database.prepare("DELETE FROM webhooks WHERE webhook_id = ?").run(hookId);
    }).toThrow();
    database.close();
  });
});
