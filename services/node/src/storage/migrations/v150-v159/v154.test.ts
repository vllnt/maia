import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../testing/database.js";
import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  storageCompatibilityOf,
} from "../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 154;
const now = "2026-12-09T10:00:00.000Z";
const nil = JSON.parse("null") as null;

const openPopulatedV153 = (path = ":memory:"): DatabaseSync => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, VERSION - 1, now);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  const connections: readonly (readonly [string, string])[] = [
    ["connection_codex", "codex-cli"],
    ["connection_claude", "claude-code"],
    ["connection_gateway", "codex-cli"],
  ];
  connections.forEach(([id, executor]) =>
    database
      .prepare(
        `INSERT INTO connections(connection_id, name, executor, config_root_kind,
           config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
         VALUES (?, ?, ?, 'maia-managed', ?, 'enabled', 2, 1, ?, ?)`,
      )
      .run(id, id.slice(11), executor, `/private/${id}`, now, now),
  );
  database
    .prepare(
      `INSERT INTO connection_gateways(connection_id, base_url, created_at)
       VALUES ('connection_gateway', 'https://gateway.example.com', ?)`,
    )
    .run(now);
  const insertReceipt = (commandId: string, sessionId: string) =>
    database
      .prepare(
        `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
           result_json, event_cursor, created_at, actor_id, target_type, target_id)
         VALUES (?, ?, 'session.start', 'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
      )
      .run(commandId, `receipt_${commandId}`, now, sessionId);

  // Pi Session with a failed activation carrying v056 failure fields.
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES ('session_pi', 'workspace_01', 1, 'pi', 'pi-rpc', 'failed', 1, ?, ?)`,
    )
    .run(now, now);
  insertReceipt("command_pi_start", "session_pi");
  database
    .prepare(
      `INSERT INTO session_runtime_activations(session_id, command_id, runtime, profile,
         status, working_directory, failure_reason, failure_code, failure_message,
         created_at, updated_at)
       VALUES ('session_pi', 'command_pi_start', 'pi', 'pi-rpc', 'failed',
         '/workspace/project', 'activation_failed', 'runtime_failed', 'Pi exited.', ?, ?)`,
    )
    .run(now, now);

  // Vendor Sessions: codex-cli (ready with completed + refused turns), claude-code (stopped), gateway (idle).
  const vendorSessions: readonly (readonly [
    string,
    string,
    string,
    string,
    null | string,
    null | string,
  ])[] = [
    [
      "session_codex",
      "codex-cli",
      "connection_codex",
      "running",
      "gpt-5.5",
      "high",
    ],
    [
      "session_claude",
      "claude-code",
      "connection_claude",
      "stopped",
      "claude-sonnet",
      nil,
    ],
    [
      "session_gateway",
      "claude-code",
      "connection_gateway",
      "idle",
      "anthropic/claude-sonnet-4.5",
      "medium",
    ],
  ];
  vendorSessions.forEach(
    ([id, executor, connectionId, state, model, effort]) => {
      database.exec("BEGIN");
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, executor, connection_id,
           model, effort, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(id, executor, connectionId, model, effort, now);
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES (?, 'workspace_01', 1, 'codex', 'codex', ?, 1, ?, ?)`,
        )
        .run(id, state, now, now);
      database.exec("COMMIT");
    },
  );

  insertReceipt("command_codex_start", "session_codex");
  database
    .prepare(
      `INSERT INTO session_runtime_activations(session_id, command_id, runtime, profile,
         status, working_directory, runtime_thread_id, runtime_session_id,
         executable_version, created_at, updated_at)
       VALUES ('session_codex', 'command_codex_start', 'codex', 'codex', 'ready',
         '/workspace/project', 'thread_codex_1', 'rt_session_1', '0.147.0', ?, ?)`,
    )
    .run(now, now);
  insertReceipt("command_codex_turn_ok", "session_codex");
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
       VALUES ('turn_codex_ok', 'session_codex', 'command_codex_turn_ok', 'completed',
         'Hello', 'rt_turn_1', 'Hi', 1, 1, ?, ?)`,
    )
    .run(now, now);
  insertReceipt("command_codex_turn_refused", "session_codex");
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, failure_reason, failure_code, failure_message,
         revision, session_revision, created_at, updated_at)
       VALUES ('turn_codex_refused', 'session_codex', 'command_codex_turn_refused', 'failed',
         'Retry', 'rt_turn_2', 'runtime_failed', 'model_rejected', 'Unknown model.',
         1, 1, ?, ?)`,
    )
    .run(now, now);
  insertReceipt("command_claude_start", "session_claude");
  database
    .prepare(
      `INSERT INTO session_runtime_activations(session_id, command_id, runtime, profile,
         status, working_directory, created_at, updated_at)
       VALUES ('session_claude', 'command_claude_start', 'codex', 'codex', 'stopped',
         '/workspace/project', ?, ?)`,
    )
    .run(now, now);

  return database;
};

const schemaNames = (
  database: DatabaseSync,
  type: "index" | "trigger" | "view",
  pattern: string,
): readonly unknown[] =>
  database
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = ? AND name LIKE ? ORDER BY name`,
    )
    .all(type, pattern)
    .map((row) => row.name);

describe(`migration ${String(VERSION)} immutable multi-binding storage`, () => {
  it("upgrades populated Pi and vendor rows with foreign keys on and preserves failure fields, indexes and triggers", () => {
    using database = openPopulatedV153();
    expect(storageCompatibilityOf(database)).toEqual({
      schemaVersion: VERSION - 1,
      verdict: "migrates",
    });

    applyMigrations(database, VERSION, now);

    expect(storageCompatibilityOf(database)).toEqual({
      schemaVersion: VERSION,
      verdict: "readable",
    });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      database
        .prepare(
          `SELECT session_id AS sessionId, sequence, executor, connection_id AS connectionId,
             model, effort
           FROM session_current_binding ORDER BY session_id`,
        )
        .all(),
    ).toEqual([
      {
        connectionId: "connection_claude",
        effort: nil,
        executor: "claude-code",
        model: "claude-sonnet",
        sequence: 1,
        sessionId: "session_claude",
      },
      {
        connectionId: "connection_codex",
        effort: "high",
        executor: "codex-cli",
        model: "gpt-5.5",
        sequence: 1,
        sessionId: "session_codex",
      },
      {
        connectionId: "connection_gateway",
        effort: "medium",
        executor: "claude-code",
        model: "anthropic/claude-sonnet-4.5",
        sequence: 1,
        sessionId: "session_gateway",
      },
    ]);
    // Failed Pi activation keeps its v056 failure columns and status index.
    expect(
      database
        .prepare(
          `SELECT status, failure_reason AS reason, failure_code AS code,
             failure_message AS message
           FROM session_runtime_activations WHERE session_id = 'session_pi'`,
        )
        .get(),
    ).toEqual({
      code: "runtime_failed",
      message: "Pi exited.",
      reason: "activation_failed",
      status: "failed",
    });
    expect(
      schemaNames(database, "index", "session_runtime_activations_%"),
    ).toEqual(["session_runtime_activations_status"]);
    expect(
      schemaNames(database, "index", "session_executor_bindings_%"),
    ).toEqual(["session_executor_bindings_connection"]);
    expect(schemaNames(database, "view", "session_current_binding")).toEqual([
      "session_current_binding",
    ]);
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'trigger'
             AND tbl_name IN ('session_executor_bindings', 'sessions', 'session_runtime_activations')
             AND name IN (
               'session_executor_bindings_immutable_delete',
               'session_executor_bindings_immutable_update',
               'session_executor_bindings_match_connection',
               'session_runtime_activations_admitted_runtime_insert',
               'session_runtime_activations_runtime_profile_immutable',
               'sessions_admitted_runtime_insert',
               'sessions_runtime_profile_immutable'
             )
           ORDER BY name`,
        )
        .all()
        .map((row) => row.name),
    ).toEqual([
      "session_executor_bindings_immutable_delete",
      "session_executor_bindings_immutable_update",
      "session_executor_bindings_match_connection",
      "session_runtime_activations_admitted_runtime_insert",
      "session_runtime_activations_runtime_profile_immutable",
      "sessions_admitted_runtime_insert",
      "sessions_runtime_profile_immutable",
    ]);
    // Historical turns get generation + account/model backfill.
    expect(
      database
        .prepare(
          `SELECT turn_id AS id, connection_id AS connectionId, model,
             runtime_thread_id AS threadId
           FROM session_turns ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      {
        connectionId: "connection_codex",
        id: "turn_codex_ok",
        model: "gpt-5.5",
        threadId: "thread_codex_1",
      },
      {
        connectionId: "connection_codex",
        id: "turn_codex_refused",
        model: "gpt-5.5",
        threadId: "thread_codex_1",
      },
    ]);
  });

  it("supports append-only binding sequences, enforces immutability and guards, and hides Pi from session_current_binding", () => {
    using database = openPopulatedV153();
    applyMigrations(database, VERSION, now);

    // Append sequence 2 and 3 on the same Session; current view exposes sequence 3 alone.
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, effort, created_at)
         VALUES ('session_claude', 2, 'codex-cli', 'connection_codex', 'gpt-5.5', 'high', ?)`,
      )
      .run(now);
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, created_at)
         VALUES ('session_claude', 3, 'claude-code', 'connection_claude', 'claude-opus', ?)`,
      )
      .run(now);
    expect(
      database
        .prepare(
          "SELECT sequence, executor, model FROM session_executor_bindings WHERE session_id = 'session_claude' ORDER BY sequence",
        )
        .all(),
    ).toEqual([
      { executor: "claude-code", model: "claude-sonnet", sequence: 1 },
      { executor: "codex-cli", model: "gpt-5.5", sequence: 2 },
      { executor: "claude-code", model: "claude-opus", sequence: 3 },
    ]);
    expect(
      database
        .prepare(
          "SELECT sequence, executor, model FROM session_current_binding WHERE session_id = 'session_claude'",
        )
        .get(),
    ).toEqual({ executor: "claude-code", model: "claude-opus", sequence: 3 });

    // Rejects sequence < 1, duplicate (session_id, sequence), mismatched account, UPDATE and DELETE.
    expect(() =>
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, sequence, executor,
             connection_id, created_at)
           VALUES ('session_claude', 0, 'claude-code', 'connection_claude', ?)`,
        )
        .run(now),
    ).toThrow(/CHECK constraint failed/u);
    expect(() =>
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, sequence, executor,
             connection_id, created_at)
           VALUES ('session_claude', 2, 'claude-code', 'connection_claude', ?)`,
        )
        .run(now),
    ).toThrow(/UNIQUE constraint failed/u);
    expect(() =>
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, sequence, executor,
             connection_id, created_at)
           VALUES ('session_claude', 4, 'claude-code', 'connection_codex', ?)`,
        )
        .run(now),
    ).toThrow(/does not match/u);
    expect(() => {
      database.exec("UPDATE session_executor_bindings SET effort = 'low'");
    }).toThrow(/immutable/u);
    expect(() => {
      database.exec("DELETE FROM session_executor_bindings");
    }).toThrow(/immutable/u);

    // Binding-first Session creation still works with BEFORE INSERT reading session_executor_bindings.
    database.exec("BEGIN");
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, executor, connection_id, created_at)
         VALUES ('session_new_vendor', 'codex-cli', 'connection_codex', ?)`,
      )
      .run(now);
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES ('session_new_vendor', 'workspace_01', 1, 'codex', 'codex', 'idle', 1, ?, ?)`,
      )
      .run(now, now);
    database.exec("COMMIT");
    expect(() =>
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
             profile, state, revision, created_at, updated_at)
           VALUES ('session_unbound', 'workspace_01', 1, 'codex', 'codex', 'idle', 1, ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/require Pi identity or an executor binding/u);

    // Restrictive FK keeps sessions(runtime, profile) locked while an activation references it.
    expect(() => {
      database.exec(
        "UPDATE sessions SET runtime = 'pi', profile = 'pi-rpc' WHERE session_id = 'session_claude'",
      );
    }).toThrow(/FOREIGN KEY constraint failed/u);

    // Deleting the stopped activation lets the Session switch to Pi and hides it from session_current_binding while keeping audit rows.
    database.exec(
      "DELETE FROM session_runtime_activations WHERE session_id = 'session_claude'",
    );
    database.exec(
      "UPDATE sessions SET runtime = 'pi', profile = 'pi-rpc' WHERE session_id = 'session_claude'",
    );
    expect(
      database
        .prepare(
          "SELECT 1 FROM session_current_binding WHERE session_id = 'session_claude'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      database
        .prepare(
          "SELECT count(*) AS count FROM session_executor_bindings WHERE session_id = 'session_claude'",
        )
        .get(),
    ).toEqual({ count: 3 });

    // Unbound Pi Session still cannot switch to codex without an executor binding.
    database.exec(
      "DELETE FROM session_runtime_activations WHERE session_id = 'session_pi'",
    );
    expect(() => {
      database.exec(
        "UPDATE sessions SET runtime = 'codex', profile = 'codex' WHERE session_id = 'session_pi'",
      );
    }).toThrow(/requires Pi identity or an executor binding/u);
  });

  it("rolls back cleanly across the rebuild on fault or foreign-key corruption", () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-v154-"));
    try {
      const faultPath = join(directory, "fault.sqlite");
      const seeded = openPopulatedV153(faultPath);
      seeded.close();

      const writer = new DatabaseSync(faultPath);
      configureDatabase(writer);
      expect(() => {
        migrationInternals.applyMigrationBatch({
          afterMigration: (version) => {
            if (version === VERSION) throw new Error("v154 injected fault");
          },
          appliedAt: now,
          database: writer,
          targetVersion: VERSION,
        });
      }).toThrow("v154 injected fault");
      writer.close();

      using reopened = new DatabaseSync(faultPath);
      configureDatabase(reopened);
      expect(readPragmaNumber(reopened, "PRAGMA user_version")).toBe(
        VERSION - 1,
      );
      expect(schemaNames(reopened, "view", "session_current_binding")).toEqual(
        [],
      );
      expect(
        reopened
          .prepare("SELECT count(*) AS count FROM session_executor_bindings")
          .get(),
      ).toEqual({ count: 3 });
      expect(reopened.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

      // With FKs enabled, the migration batch rejects pre-existing FK corruption before commit.
      const corruptPath = join(directory, "corrupt.sqlite");
      const corrupt = openPopulatedV153(corruptPath);
      corrupt.exec("PRAGMA foreign_keys = OFF");
      corrupt
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, executor, connection_id, created_at)
           VALUES ('session_missing_parent', 'codex-cli', 'connection_codex', ?)`,
        )
        .run(now);
      corrupt.exec("PRAGMA foreign_keys = ON");
      expect(() => {
        applyMigrations(corrupt, VERSION, now);
      }).toThrow(/foreign key check/u);
      expect(readPragmaNumber(corrupt, "PRAGMA user_version")).toBe(
        VERSION - 1,
      );
      corrupt.close();
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
