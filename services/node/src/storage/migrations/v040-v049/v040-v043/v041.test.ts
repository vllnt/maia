import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-29T10:00:00.000Z";

const openAtForty = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 34, at);
  database.exec(`
    INSERT INTO projects(project_id, name, revision, created_at, updated_at)
      VALUES ('project_01', 'First', 1, '${at}', '${at}');
    INSERT INTO workspaces(workspace_id, project_id, name, kind, state,
        revision, created_at, updated_at)
      VALUES ('workspace_01', 'project_01', 'First', 'local-main', 'ready', 1,
        '${at}', '${at}');
    INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
        profile, state, revision, created_at, updated_at)
      VALUES ('session_01', 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 2,
        '${at}', '${at}');
  `);
  applyMigrations(database, 40, at);
  database.exec(`
    INSERT INTO command_receipts(command_id, receipt_id, method,
        request_digest, result_json, event_cursor, created_at, actor_id,
        target_type, target_id)
      VALUES ('command_start', 'receipt_start', 'session.start',
        'digest_start', '{}', 0, '${at}', 'actor_local_user', 'session',
        'session_01');
    INSERT INTO session_runtime_activations(session_id, command_id, runtime,
        profile, status, working_directory, runtime_thread_id,
        runtime_session_id, executable_version, provider_pool_id, provider_id,
        model, failure_reason, created_at, updated_at)
      VALUES ('session_01', 'command_start', 'pi', 'pi-rpc', 'ready',
        '/workspace', 'thread_01', 'runtime_session_01', '1.0.0',
        'pool_default', 'openai-codex', 'openai-codex/gpt-5.5', NULL,
        '${at}', '${at}');
  `);
  return database;
};

const activations = (database: DatabaseSync) =>
  database.prepare("SELECT * FROM session_runtime_activations").all();

const stop = (database: DatabaseSync) => {
  database.exec(
    "UPDATE session_runtime_activations SET status = 'stopped' WHERE session_id = 'session_01'",
  );
};

describe("migration 41: Session stop and resume", () => {
  it("copies every activation and lets a stopped one keep its thread", () => {
    const database = openAtForty();
    const before = activations(database);
    expect(() => {
      stop(database);
    }).toThrow();
    applyMigrations(database, 41, at);
    expect(activations(database)).toEqual(before);
    stop(database);
    expect(
      database
        .prepare(
          "SELECT status, runtime_thread_id AS thread FROM session_runtime_activations",
        )
        .all(),
    ).toEqual([{ status: "stopped", thread: "thread_01" }]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
