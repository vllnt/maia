import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 137;
const now = "2026-12-05T10:00:00.000Z";
const digest = "a".repeat(64);

/** A store at `version`, foreign keys off so a message needs no Session rows. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const seedMessage = (database: DatabaseSync): void => {
  database.exec(`
    INSERT INTO session_messages(message_id, workspace_id, sender_session_id,
      recipient_session_id, recipient_mailbox_id, subject, body, content_bytes,
      content_digest, created_at)
    VALUES ('message_1', 'workspace_a', 'session_a', 'session_b', 'mailbox_b',
      'hi', 'hello', 7, '${digest}', '${now}');
    INSERT INTO session_deliveries(delivery_id, mailbox_id, message_id,
      mailbox_sequence, state, created_at)
    VALUES ('delivery_1', 'mailbox_b', 'message_1', 1, 'pending', '${now}');
  `);
};

describe(`migration ${String(VERSION)} Session messages across Workspaces`, () => {
  it("keeps every message and delivery, each message in one Workspace for both ends", () => {
    const database = openAt(VERSION - 1);
    seedMessage(database);
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare(
          `SELECT m.message_id AS message, m.workspace_id AS recipient,
             m.sender_workspace_id AS sender, d.delivery_id AS delivery,
             d.state
           FROM session_messages m JOIN session_deliveries d USING (message_id)`,
        )
        .all(),
    ).toEqual([
      {
        delivery: "delivery_1",
        message: "message_1",
        recipient: "workspace_a",
        sender: "workspace_a",
        state: "pending",
      },
    ]);
  });

  it("keeps messages immutable and deliveries retained", () => {
    const database = openAt(VERSION - 1);
    seedMessage(database);
    applyMigrations(database, VERSION, now);
    const run = (sql: string) => () => {
      database.exec(sql);
    };
    expect(run("UPDATE session_messages SET subject = 'changed'")).toThrow(
      /immutable/u,
    );
    expect(run("DELETE FROM session_messages")).toThrow(/retained/u);
    expect(run("DELETE FROM session_deliveries")).toThrow(/retained/u);
  });
});
