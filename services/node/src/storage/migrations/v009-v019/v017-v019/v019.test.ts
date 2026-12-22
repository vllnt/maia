import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-21T00:00:00.000Z";

const seedSession = (
  database: DatabaseSync,
  suffix: string,
  workspace = "workspace_mailbox",
): void => {
  database.exec(`
    INSERT OR IGNORE INTO projects(project_id, name, revision, created_at, updated_at)
    VALUES ('project_mailbox', 'Mailbox', 1, '${recordedAt}', '${recordedAt}');
    INSERT OR IGNORE INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at, updated_at
    ) VALUES (
      '${workspace}', 'project_mailbox', '${workspace}', 'local-main', 'ready', 1,
      '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES (
      'session_${suffix}', '${workspace}', 1, 'codex', 'codex', 'idle', 1,
      '${recordedAt}', '${recordedAt}'
    );
  `);
};

const makeVersionEighteenDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 18, recordedAt);
  return database;
};

const tableExists = (database: DatabaseSync, name: string): boolean =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

describe("schema-v19 Session mailbox migration", () => {
  it("rolls an interrupted migration back to v18", () => {
    const database = makeVersionEighteenDatabase();
    seedSession(database, "rollback");
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 19) throw new Error("v19 migration interrupted");
        },
        appliedAt: recordedAt,
        database,
        targetVersion: 19,
      });
    }).toThrow(/v19 migration interrupted/u);
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(18);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v18");
    expect(tableExists(database, "session_mailboxes")).toBe(false);
    database.close();
  });

  it("backfills one exact mailbox per existing Session", () => {
    const database = makeVersionEighteenDatabase();
    seedSession(database, "one");
    seedSession(database, "two");
    applyMigrations(database, 19, recordedAt);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v19");
    expect(
      database
        .prepare(
          "SELECT session_id AS sessionId, workspace_id AS workspaceId FROM session_mailboxes ORDER BY session_id",
        )
        .all(),
    ).toEqual([
      { sessionId: "session_one", workspaceId: "workspace_mailbox" },
      { sessionId: "session_two", workspaceId: "workspace_mailbox" },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("enforces distinct same-Workspace Session message identity", () => {
    const database = makeVersionEighteenDatabase();
    seedSession(database, "sender");
    seedSession(database, "recipient");
    applyMigrations(database, 19, recordedAt);
    const mailbox = database
      .prepare(
        "SELECT mailbox_id AS id FROM session_mailboxes WHERE session_id = ?",
      )
      .get("session_recipient") as { readonly id: string };
    const insert = database.prepare(`INSERT INTO session_messages(
      message_id, workspace_id, sender_session_id, recipient_session_id,
      recipient_mailbox_id, subject, body, content_bytes, content_digest, created_at
    ) VALUES (?, 'workspace_mailbox', ?, 'session_recipient', ?, 's', 'b', 2, ?, ?)`);
    expect(() =>
      insert.run(
        "message_self",
        "session_recipient",
        mailbox.id,
        "a".repeat(64),
        recordedAt,
      ),
    ).toThrow();
    expect(() =>
      insert.run(
        "message_invalid_digest",
        "session_sender",
        mailbox.id,
        "g".repeat(64),
        recordedAt,
      ),
    ).toThrow();
    insert.run(
      "message_valid",
      "session_sender",
      mailbox.id,
      "a".repeat(64),
      recordedAt,
    );
    const senderMailbox = database
      .prepare(
        "SELECT mailbox_id AS id FROM session_mailboxes WHERE session_id = ?",
      )
      .get("session_sender") as { readonly id: string };
    expect(() =>
      database
        .prepare(
          `INSERT INTO session_deliveries(
             delivery_id, mailbox_id, message_id, mailbox_sequence, state, created_at
           ) VALUES ('delivery_wrong', ?, 'message_valid', 1, 'pending', ?)`,
        )
        .run(senderMailbox.id, recordedAt),
    ).toThrow();
    database
      .prepare(
        `INSERT INTO session_deliveries(
           delivery_id, mailbox_id, message_id, mailbox_sequence, state, created_at
         ) VALUES ('delivery_valid', ?, 'message_valid', 1, 'pending', ?)`,
      )
      .run(mailbox.id, recordedAt);
    expect(() =>
      database
        .prepare(
          "UPDATE session_messages SET body = 'changed' WHERE message_id = ?",
        )
        .run("message_valid"),
    ).toThrow(/immutable/u);
    expect(() =>
      database
        .prepare("DELETE FROM session_deliveries WHERE delivery_id = ?")
        .run("delivery_valid"),
    ).toThrow(/retained/u);
    database.close();
  });
});
