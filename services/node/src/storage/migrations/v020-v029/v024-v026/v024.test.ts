import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-24T01:00:00.000Z";
const sqliteNull = JSON.parse("null") as null;

const addReceipt = (database: DatabaseSync, commandId: string): void => {
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, 'session.start', ?, '{}', 0, ?, 'actor_local_user',
        'session', ?)`,
    )
    .run(
      commandId,
      `receipt_${commandId}`,
      `digest_${commandId}`,
      recordedAt,
      commandId.replace("command_", "session_"),
    );
};

const makeVersionTwentyThreeDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 23, recordedAt);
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
  `);
  return database;
};

const addSession = (
  database: DatabaseSync,
  input: {
    readonly id: string;
    readonly profile: "codex" | "pi-rpc";
    readonly runtime: "codex" | "pi";
    readonly state: "failed" | "running";
  },
): void => {
  database
    .prepare(
      `INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (?, 'workspace_one', 1, ?, ?, ?, 2, ?, ?)`,
    )
    .run(
      input.id,
      input.runtime,
      input.profile,
      input.state,
      recordedAt,
      recordedAt,
    );
};

describe("schema-v24 managed Pi provider selection", () => {
  it("persists exact selections and terminalizes pre-cutover Pi activations", () => {
    const database = makeVersionTwentyThreeDatabase();
    addReceipt(database, "command_pi_active");
    addReceipt(database, "command_pi_failed");
    addReceipt(database, "command_codex");
    addReceipt(database, "command_pi_queued_turn");
    addReceipt(database, "command_pi_running_turn");
    addSession(database, {
      id: "session_pi_active",
      profile: "pi-rpc",
      runtime: "pi",
      state: "running",
    });
    addSession(database, {
      id: "session_pi_failed",
      profile: "pi-rpc",
      runtime: "pi",
      state: "failed",
    });
    addSession(database, {
      id: "session_codex",
      profile: "codex",
      runtime: "codex",
      state: "running",
    });
    database.exec(`
      INSERT INTO session_runtime_activations(
        session_id, command_id, runtime, profile, status, working_directory,
        runtime_thread_id, runtime_session_id, executable_version,
        failure_reason, created_at, updated_at
      ) VALUES
      (
        'session_pi_active', 'command_pi_active', 'pi', 'pi-rpc', 'ready',
        '/workspace', 'legacy-thread', 'legacy-session', '0.73.1', NULL,
        '${recordedAt}', '${recordedAt}'
      ),
      (
        'session_pi_failed', 'command_pi_failed', 'pi', 'pi-rpc', 'failed',
        '/workspace', NULL, NULL, NULL, 'runtime_exited',
        '${recordedAt}', '${recordedAt}'
      ),
      (
        'session_codex', 'command_codex', 'codex', 'codex', 'ready',
        '/workspace', 'codex-thread', 'codex-session', '1.0.0', NULL,
        '${recordedAt}', '${recordedAt}'
      );
      INSERT INTO session_turns(
        turn_id, session_id, command_id, state, input_text, runtime_turn_id,
        revision, session_revision, created_at, updated_at
      ) VALUES
      (
        'turn_pi_queued', 'session_pi_active', 'command_pi_queued_turn',
        'queued', 'Queued before cutover.', NULL, 1, 1, '${recordedAt}',
        '${recordedAt}'
      ),
      (
        'turn_pi_running', 'session_pi_active', 'command_pi_running_turn',
        'running', 'Running during cutover.', 'legacy-runtime-turn', 1, 2,
        '${recordedAt}', '${recordedAt}'
      );
    `);

    applyMigrations(database, 24, "2026-08-24T01:05:00.000Z");

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(24);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v24");
    expect(
      database
        .prepare(
          `SELECT status, runtime_thread_id AS runtimeThreadId,
            runtime_session_id AS runtimeSessionId,
            executable_version AS executableVersion,
            provider_pool_id AS providerPoolId, provider_id AS providerId,
            model, failure_reason AS failureReason
           FROM session_runtime_activations
           WHERE session_id = 'session_pi_active'`,
        )
        .get(),
    ).toEqual({
      executableVersion: sqliteNull,
      failureReason: "activation_failed",
      model: sqliteNull,
      providerId: sqliteNull,
      providerPoolId: sqliteNull,
      runtimeSessionId: sqliteNull,
      runtimeThreadId: sqliteNull,
      status: "failed",
    });
    expect(
      database
        .prepare(
          "SELECT state, revision FROM sessions WHERE session_id = 'session_pi_active'",
        )
        .get(),
    ).toEqual({ revision: 5, state: "failed" });
    expect(
      database
        .prepare(
          `SELECT turn_id AS turnId, state, failure_reason AS failureReason,
            revision, session_revision AS sessionRevision
           FROM session_turns WHERE session_id = 'session_pi_active'
           ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      {
        failureReason: "runtime_failed",
        revision: 2,
        sessionRevision: 4,
        state: "failed",
        turnId: "turn_pi_queued",
      },
      {
        failureReason: "runtime_exited",
        revision: 2,
        sessionRevision: 5,
        state: "outcome-unknown",
        turnId: "turn_pi_running",
      },
    ]);
    expect(
      database
        .prepare(
          `SELECT status, failure_reason AS failureReason
           FROM session_runtime_activations
           WHERE session_id = 'session_pi_failed'`,
        )
        .get(),
    ).toEqual({ failureReason: "activation_failed", status: "failed" });
    expect(
      database
        .prepare(
          `SELECT runtime_thread_id AS runtimeThreadId,
            runtime_session_id AS runtimeSessionId,
            executable_version AS executableVersion
           FROM session_runtime_activations
           WHERE session_id = 'session_codex'`,
        )
        .get(),
    ).toEqual({
      executableVersion: "1.0.0",
      runtimeSessionId: "codex-session",
      runtimeThreadId: "codex-thread",
    });

    addReceipt(database, "command_pi_new");
    database.exec(`
      INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (
        'session_pi_new', 'workspace_one', 1, 'pi', 'pi-rpc', 'starting', 2,
        '${recordedAt}', '${recordedAt}'
      );
      INSERT INTO session_runtime_activations(
        session_id, command_id, runtime, profile, status, working_directory,
        provider_pool_id, provider_id, model, created_at, updated_at
      ) VALUES (
        'session_pi_new', 'command_pi_new', 'pi', 'pi-rpc', 'queued',
        '/workspace', 'pool_default', 'openai-codex',
        'openai-codex/gpt-5.5', '${recordedAt}', '${recordedAt}'
      );
    `);
    expect(
      database
        .prepare(
          `SELECT provider_pool_id AS poolId, provider_id AS providerId, model
           FROM session_runtime_activations
           WHERE session_id = 'session_pi_new'`,
        )
        .get(),
    ).toEqual({
      model: "openai-codex/gpt-5.5",
      poolId: "pool_default",
      providerId: "openai-codex",
    });

    addReceipt(database, "command_pi_missing");
    addSession(database, {
      id: "session_pi_missing",
      profile: "pi-rpc",
      runtime: "pi",
      state: "running",
    });
    expect(() => {
      database.exec(`
        INSERT INTO session_runtime_activations(
          session_id, command_id, runtime, profile, status, working_directory,
          created_at, updated_at
        ) VALUES (
          'session_pi_missing', 'command_pi_missing', 'pi', 'pi-rpc', 'queued',
          '/workspace', '${recordedAt}', '${recordedAt}'
        );
      `);
    }).toThrow();
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
