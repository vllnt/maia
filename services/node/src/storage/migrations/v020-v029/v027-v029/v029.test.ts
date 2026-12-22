import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { receiptResultFromCommand } from "../../../../command-receipt/storage/index.js";
import {
  listSessionEvents,
  sessionStartResultFromCommand,
} from "../../../../session/storage/index.js";
import { showSession } from "../../../../session/storage/record/index.js";
import { getPersistedCommand } from "../../../journal/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-09-04T13:20:00.000Z";

const makeVersionTwentyEightDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 28, recordedAt);
  database.exec(`
    INSERT INTO projects(
      project_id, name, revision, created_at, updated_at
    ) VALUES ('project_one', 'Project one', 1, '${recordedAt}', '${recordedAt}');
    INSERT INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at,
      updated_at
    ) VALUES (
      'workspace_one', 'project_one', 'Workspace one', 'local-main', 'ready',
      1, '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES
      ('session_codex', 'workspace_one', 1, 'codex', 'codex', 'running', 2,
        '${recordedAt}', '${recordedAt}'),
      ('session_codex_idle', 'workspace_one', 1, 'codex', 'codex', 'idle', 1,
        '${recordedAt}', '${recordedAt}'),
      ('session_pi', 'workspace_one', 1, 'pi', 'pi-rpc', 'starting', 2,
        '${recordedAt}', '${recordedAt}');
    INSERT INTO command_receipts(
      command_id, receipt_id, method, request_digest, result_json,
      event_cursor, created_at, actor_id, target_type, target_id
    ) VALUES
      ('command_codex', 'receipt_codex', 'session.start', 'digest_codex',
        '{"createdAt":"${recordedAt}","id":"session_codex","projectId":"project_one","revision":"2","runtime":"codex","schemaVersion":2,"state":"running","updatedAt":"${recordedAt}","workspaceId":"workspace_one","workspaceRevision":"1"}',
        0, '${recordedAt}', 'actor_local_user', 'session', 'session_codex'),
      ('command_codex_idle', 'receipt_codex_idle', 'session.start',
        'digest_codex_idle', '{"legacy":true}', 0, '${recordedAt}',
        'actor_local_user', 'session', 'session_codex_idle'),
      ('command_pi', 'receipt_pi', 'session.start', 'digest_pi',
        '{"createdAt":"${recordedAt}","id":"session_pi","profile":"pi-rpc","projectId":"project_one","revision":"2","runtime":"pi","schemaVersion":3,"state":"starting","updatedAt":"${recordedAt}","workspaceId":"workspace_one","workspaceRevision":"1"}',
        0, '${recordedAt}', 'actor_local_user', 'session', 'session_pi');
    INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
    VALUES ('session', 'session_codex', 2), ('session', 'session_pi', 2);
    INSERT INTO domain_events(
      aggregate_type, aggregate_id, aggregate_sequence, event_type,
      payload_json, recorded_at, command_id
    ) VALUES
      ('session', 'session_codex', 2, 'session.start.requested',
        '{"runtime":"codex"}', '${recordedAt}', 'command_codex'),
      ('session', 'session_pi', 2, 'session.start.requested',
        '{"runtime":"pi","profile":"pi-rpc"}', '${recordedAt}',
        'command_pi');
    UPDATE command_receipts
    SET event_cursor = (
      SELECT global_sequence FROM domain_events
      WHERE domain_events.command_id = command_receipts.command_id
    )
    WHERE command_id IN ('command_codex', 'command_pi');
    INSERT INTO session_runtime_activations(
      session_id, command_id, runtime, profile, status, working_directory,
      runtime_thread_id, runtime_session_id, executable_version,
      provider_pool_id, provider_id, model, failure_reason, created_at,
      updated_at
    ) VALUES
      ('session_codex', 'command_codex', 'codex', 'codex', 'ready',
        '/workspace', 'codex-thread', 'codex-session', '1.0.0', NULL, NULL,
        NULL, NULL, '${recordedAt}', '${recordedAt}'),
      ('session_pi', 'command_pi', 'pi', 'pi-rpc', 'queued', '/workspace',
        NULL, NULL, NULL, 'pool_default', 'openai-codex',
        'openai-codex/gpt-5.5', NULL, '${recordedAt}', '${recordedAt}');
  `);
  return database;
};

const rows = (database: DatabaseSync, table: string): readonly unknown[] =>
  database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();

// The journal keeps these columns through every later migration.
const journalHistory = (database: DatabaseSync): readonly unknown[] =>
  database
    .prepare(
      `SELECT global_sequence, aggregate_type, aggregate_id, aggregate_sequence,
         event_type, payload_json, recorded_at, command_id
       FROM domain_events ORDER BY global_sequence`,
    )
    .all();

describe("schema-v29 fixed Pi Session writes", () => {
  it("preserves history while fencing new and mutable runtime identities", () => {
    const database = makeVersionTwentyEightDatabase();
    const sessionsBefore = rows(database, "sessions");
    const activationsBefore = rows(database, "session_runtime_activations");
    const receiptsBefore = rows(database, "command_receipts");
    const eventsBefore = journalHistory(database);

    applyMigrations(database, 29, "2026-09-04T13:25:00.000Z");

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(29);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v29");
    expect(rows(database, "sessions")).toEqual(sessionsBefore);
    expect(rows(database, "session_runtime_activations")).toEqual(
      activationsBefore,
    );
    expect(rows(database, "command_receipts")).toEqual(receiptsBefore);
    expect(journalHistory(database)).toEqual(eventsBefore);

    const verifyCurrentProjections = () => {
      (
        [
          ["session_codex", "command_codex", "running"],
          ["session_pi", "command_pi", "starting"],
        ] as const
      ).forEach(([sessionId, commandId, state]) => {
        const shown = showSession(database, sessionId).session;
        expect(shown).toMatchObject({
          id: sessionId,
          schemaVersion: 4,
          state,
        });
        expect(shown).not.toHaveProperty("profile");
        expect(shown).not.toHaveProperty("runtime");
        expect(
          listSessionEvents(database, {
            afterSessionCursor: "0",
            limit: 32,
            sessionId,
          }).items,
        ).toEqual([
          expect.objectContaining({
            eventType: "session.start.requested",
            payload: {},
            schemaVersion: 4,
          }),
        ]);
        const persisted = getPersistedCommand(database, commandId);
        expect(persisted).toBeDefined();
        if (persisted === undefined)
          throw new Error("missing persisted command");
        const projected = sessionStartResultFromCommand(
          commandId,
          persisted,
        ).session;
        // Receipts are snapshots at mutation time; the observed fields are live.
        const {
          activity: _activity,
          latestTurnState: _turn,
          prompt: _prompt,
          status: _status,
          ...snapshot
        } = shown;
        expect(projected).toEqual(snapshot);
        const receipt = receiptResultFromCommand(commandId, persisted, "1");
        expect(receipt.result).toEqual(snapshot);
        expect(receipt.result).not.toHaveProperty("activity");
        expect(receipt.result).not.toHaveProperty("status");
        expect(receipt.result).not.toHaveProperty("latestTurnState");
        expect(receipt.result).not.toHaveProperty("profile");
        expect(receipt.result).not.toHaveProperty("runtime");
      });
    };

    expect(() => {
      database.exec(`
        INSERT INTO sessions(
          session_id, workspace_id, workspace_revision, runtime, profile,
          state, revision, created_at, updated_at
        ) VALUES (
          'session_new_codex', 'workspace_one', 1, 'codex', 'codex', 'idle',
          1, '${recordedAt}', '${recordedAt}'
        );
      `);
    }).toThrow(/fixed Pi identity/u);
    expect(() => {
      database.exec(
        "UPDATE sessions SET runtime = 'pi', profile = 'pi-rpc' " +
          "WHERE session_id = 'session_codex'",
      );
    }).toThrow(/immutable/u);
    expect(() => {
      database.exec(`
        INSERT INTO session_runtime_activations(
          session_id, command_id, runtime, profile, status,
          working_directory, created_at, updated_at
        ) VALUES (
          'session_codex_idle', 'command_codex_idle', 'codex', 'codex',
          'queued', '/workspace', '${recordedAt}', '${recordedAt}'
        );
      `);
    }).toThrow(/fixed Pi identity/u);
    expect(() => {
      database.exec(
        "UPDATE session_runtime_activations SET runtime = 'codex', " +
          "profile = 'codex' WHERE session_id = 'session_pi'",
      );
    }).toThrow(/immutable/u);

    database.exec(`
      INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (
        'session_new_pi', 'workspace_one', 1, 'pi', 'pi-rpc', 'idle', 1,
        '${recordedAt}', '${recordedAt}'
      );
    `);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    // Current readers require the current schema; v29 assertions above stay at v29.
    applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
    verifyCurrentProjections();
    // Migration 72 adds the receipt revision; the original columns stay.
    expect(
      database
        .prepare(
          `SELECT command_id, receipt_id, method, request_digest, result_json,
             event_cursor, created_at, actor_id, target_type, target_id
           FROM command_receipts ORDER BY rowid`,
        )
        .all(),
    ).toEqual(receiptsBefore);
    expect(journalHistory(database)).toEqual(eventsBefore);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
