import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readPragmaString,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-17T20:00:00.000Z";
const closureSha256 = "a".repeat(64);
const manifestSha256 = "b".repeat(64);
const interpreterSha256 = "c".repeat(64);
const entrySha256 = "d".repeat(64);
const planDigest = "e".repeat(64);

const addReceipt = (database: DatabaseSync, commandId: string): void => {
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, 'test.command', ?, '{}', 0, ?, 'actor_local_user',
        'session', 'session_codex')`,
    )
    .run(commandId, `receipt_${commandId}`, `digest_${commandId}`, recordedAt);
};

const seedWorkspace = (database: DatabaseSync): void => {
  database.exec(`
    INSERT INTO projects(
      sequence, project_id, name, revision, created_at, updated_at
    ) VALUES (3, 'project_one', 'Project one', 1, '${recordedAt}', '${recordedAt}');

    INSERT INTO workspaces(
      sequence, workspace_id, project_id, name, kind, state, revision,
      created_at, updated_at
    ) VALUES (
      5, 'workspace_one', 'project_one', 'Workspace one', 'local-main',
      'ready', 1, '${recordedAt}', '${recordedAt}'
    );
  `);
};

const seedLegacySessions = (database: DatabaseSync): void => {
  addReceipt(database, "command_activate_codex");
  addReceipt(database, "command_turn_codex");
  addReceipt(database, "command_turn_high_watermark");
  database.exec(`
    INSERT INTO sessions(
      sequence, session_id, workspace_id, workspace_revision, runtime, state,
      revision, created_at, updated_at
    ) VALUES (
      7, 'session_codex', 'workspace_one', 1, 'codex', 'running', 4,
      '${recordedAt}', '${recordedAt}'
    );

    INSERT INTO session_runtime_activations(
      session_id, command_id, runtime, status, working_directory,
      runtime_thread_id, runtime_session_id, executable_version,
      failure_reason, created_at, updated_at
    ) VALUES (
      'session_codex', 'command_activate_codex', 'codex', 'ready',
      '/tmp/workspace-one', 'thread_codex', 'runtime_session_codex', '1.2.3',
      NULL, '${recordedAt}', '${recordedAt}'
    );

    INSERT INTO session_turns(
      sequence, turn_id, session_id, command_id, state, input_text,
      runtime_turn_id, response_text, token_usage_json, failure_reason,
      revision, session_revision, created_at, updated_at
    ) VALUES (
      9, 'turn_codex', 'session_codex', 'command_turn_codex', 'completed',
      'legacy input', 'runtime_turn_codex', 'legacy output', '{"total":2}',
      NULL, 3, 4, '${recordedAt}', '${recordedAt}'
    );

    INSERT INTO sessions(
      sequence, session_id, workspace_id, workspace_revision, runtime, state,
      revision, created_at, updated_at
    ) VALUES (
      31, 'session_deleted', 'workspace_one', 1, 'codex', 'idle', 1,
      '${recordedAt}', '${recordedAt}'
    );
    DELETE FROM sessions WHERE session_id = 'session_deleted';

    INSERT INTO session_turns(
      sequence, turn_id, session_id, command_id, state, input_text, revision,
      session_revision, created_at, updated_at
    ) VALUES (
      37, 'turn_deleted', 'session_codex', 'command_turn_high_watermark',
      'queued', 'deleted input', 1, 4, '${recordedAt}', '${recordedAt}'
    );
    DELETE FROM session_turns WHERE turn_id = 'turn_deleted';
  `);
};

const seedPiAuthorization = (database: DatabaseSync): void => {
  database.exec(`
    INSERT INTO pi_rpc_artifact_manifests(
      closure_sha256, package_root_path, package_root_device,
      package_root_inode, package_name, package_version,
      package_manifest_sha256, excluded_bin_entry_count, file_count,
      total_bytes, manifest_bytes, created_at
    ) VALUES (
      '${closureSha256}', '/opt/pi', 1, 2, '@mariozechner/pi-coding-agent',
      '0.84.2', '${manifestSha256}', 0, 1, 1, 1, '${recordedAt}'
    );

    INSERT INTO pi_rpc_authorization_plans(
      plan_id, integration, target_adapter, interpreter_path,
      interpreter_device, interpreter_inode, interpreter_size_bytes,
      interpreter_sha256, interpreter_architecture, interpreter_version,
      entry_path, entry_device, entry_inode, entry_size_bytes, entry_sha256,
      package_root_path, package_root_device, package_root_inode,
      closure_sha256, adapter_version, owner_kinds_json,
      conversation_policy_revision, vouch_policy_revision, plan_json,
      plan_digest, plan_bytes, created_at, created_at_ms, expires_at,
      expires_at_ms
    ) VALUES (
      'plan_one', 'pi-rpc', 'pi-rpc', '/opt/node', 1, 3, 10,
      '${interpreterSha256}', 'arm64', '24.19.0', '/opt/pi/cli.js', 1, 4, 10,
      '${entrySha256}', '/opt/pi', 1, 2, '${closureSha256}', '1.0.0',
      '["pi-rpc-probe"]', 'conversation-v1', 'vouch-v1', '{}',
      '${planDigest}', 2, '${recordedAt}', 1000,
      '2026-08-17T20:05:00.000Z', 301000
    );

    INSERT INTO pi_rpc_authorization_revisions(
      authorization_revision, integration, state, plan_id, plan_digest,
      interpreter_path, interpreter_device, interpreter_inode,
      interpreter_size_bytes, interpreter_sha256, interpreter_architecture,
      entry_path, entry_device, entry_inode, entry_size_bytes, entry_sha256,
      package_root_path, package_root_device, package_root_inode,
      closure_sha256, adapter_version, owner_kinds_json,
      conversation_policy_revision, vouch_policy_revision, created_at,
      updated_at
    ) VALUES (
      5, 'pi-rpc', 'active', 'plan_one', '${planDigest}', '/opt/node', 1, 3,
      10, '${interpreterSha256}', 'arm64', '/opt/pi/cli.js', 1, 4, 10,
      '${entrySha256}', '/opt/pi', 1, 2, '${closureSha256}', '1.0.0',
      '["pi-rpc-probe"]', 'conversation-v1', 'vouch-v1', '${recordedAt}',
      '${recordedAt}'
    );
  `);
  const insertPermit = database.prepare(`
    INSERT INTO pi_rpc_authorization_permits(
      sequence, permit_id, integration, authorization_revision, owner_kind,
      scope_command_id, runtime_session_id, interpreter_sha256, entry_sha256,
      closure_sha256, adapter_version, conversation_policy_revision,
      vouch_policy_revision, fence_id, state, issued_at, issued_at_ms,
      expires_at, expires_at_ms, terminal_at, terminal_at_ms, terminal_reason
    ) VALUES (
      ?, ?, 'pi-rpc', 5, 'pi-rpc-probe', ?, ?, '${interpreterSha256}',
      '${entrySha256}', '${closureSha256}', '1.0.0', 'conversation-v1',
      'vouch-v1', ?, 'terminal', '${recordedAt}', 1000,
      '2026-08-17T20:00:02.000Z', 3000, '2026-08-17T20:00:01.000Z',
      2000, 'completed'
    )
  `);
  insertPermit.run(
    11,
    "permit_probe",
    "scope_probe",
    "runtime_probe",
    "fence_probe",
  );
  insertPermit.run(
    29,
    "permit_deleted",
    "scope_deleted",
    "runtime_deleted",
    "fence_deleted",
  );
  database
    .prepare(
      "DELETE FROM pi_rpc_authorization_permits WHERE permit_id = 'permit_deleted'",
    )
    .run();
};

const makeVersionThirteenDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 13, recordedAt);
  seedWorkspace(database);
  seedLegacySessions(database);
  seedPiAuthorization(database);
  return database;
};

const addPiSessionPermit = (
  database: DatabaseSync,
  authorizationRevision = 5,
): void => {
  database
    .prepare(
      `INSERT INTO pi_rpc_authorization_permits(
        permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, runtime_session_id, interpreter_sha256, entry_sha256,
        closure_sha256, adapter_version, conversation_policy_revision,
        vouch_policy_revision, fence_id, state, issued_at, issued_at_ms,
        expires_at, expires_at_ms
      ) VALUES (
        ?, 'pi-rpc', ?, 'pi-rpc-session', ?, ?, ?, ?, ?, '1.0.0',
        'conversation-v1', 'vouch-v1', ?, 'issued', ?, 4000,
        '2026-08-17T20:00:06.000Z', 6000
      )`,
    )
    .run(
      `permit_session_${String(authorizationRevision)}`,
      authorizationRevision,
      `scope_session_${String(authorizationRevision)}`,
      `runtime_session_${String(authorizationRevision)}`,
      interpreterSha256,
      entrySha256,
      closureSha256,
      `fence_session_${String(authorizationRevision)}`,
      recordedAt,
    );
};

describe("schema-v14 Pi RPC Session authority migration", () => {
  it("rolls an interrupted v14 rebuild back to the complete v13 schema", () => {
    const database = makeVersionThirteenDatabase();

    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 14) throw new Error("v14 migration interrupted");
        },
        appliedAt: "2026-08-17T20:10:00.000Z",
        database,
        targetVersion: 14,
      });
    }).toThrow(/v14 migration interrupted/u);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(13);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v13");
    expect(
      database
        .prepare("SELECT name FROM pragma_table_info('sessions') ORDER BY cid")
        .all()
        .some(
          (column) => (column as { readonly name: string }).name === "profile",
        ),
    ).toBe(false);
    expect(
      database
        .prepare(
          "SELECT runtime FROM sessions WHERE session_id = 'session_codex'",
        )
        .get(),
    ).toEqual({ runtime: "codex" });
    expect(
      database
        .prepare(
          `SELECT owner_kind AS ownerKind
           FROM pi_rpc_authorization_permits WHERE permit_id = 'permit_probe'`,
        )
        .get(),
    ).toEqual({ ownerKind: "pi-rpc-probe" });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("restores deleted-only AUTOINCREMENT high-water marks", () => {
    const database = makeVersionThirteenDatabase();
    database.exec(`
      DELETE FROM session_runtime_activations;
      DELETE FROM session_turns;
      DELETE FROM sessions;
      DELETE FROM pi_rpc_authorization_permits;
    `);

    applyMigrations(database, 14, "2026-08-17T20:10:00.000Z");

    expect(
      database
        .prepare(
          `SELECT name, seq FROM sqlite_sequence
           WHERE name IN (
             'sessions', 'session_turns', 'pi_rpc_authorization_permits'
           ) ORDER BY name`,
        )
        .all(),
    ).toEqual([
      { name: "pi_rpc_authorization_permits", seq: 29 },
      { name: "session_turns", seq: 37 },
      { name: "sessions", seq: 31 },
    ]);
    database.close();
  });

  it("upgrades v13 without losing Codex rows, identities, sequences, or constraints", () => {
    const database = makeVersionThirteenDatabase();

    applyMigrations(database, 14, "2026-08-17T20:10:00.000Z");

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(14);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v14");
    expect(
      database
        .prepare(
          "SELECT version, name FROM schema_migrations WHERE version = 14",
        )
        .get(),
    ).toEqual({ name: "pi-rpc-session-authority", version: 14 });
    expect(
      database.prepare("SELECT COUNT(*) AS value FROM schema_migrations").get(),
    ).toEqual({ value: 14 });

    expect(
      database
        .prepare(
          `SELECT sequence, session_id AS sessionId, runtime, profile, state,
            revision
           FROM sessions WHERE session_id = 'session_codex'`,
        )
        .get(),
    ).toEqual({
      profile: "codex",
      revision: 4,
      runtime: "codex",
      sequence: 7,
      sessionId: "session_codex",
      state: "running",
    });
    expect(
      database
        .prepare(
          `SELECT command_id AS commandId, runtime, profile,
            runtime_thread_id AS runtimeThreadId,
            runtime_session_id AS runtimeSessionId,
            executable_version AS executableVersion
           FROM session_runtime_activations
           WHERE session_id = 'session_codex'`,
        )
        .get(),
    ).toEqual({
      commandId: "command_activate_codex",
      executableVersion: "1.2.3",
      profile: "codex",
      runtime: "codex",
      runtimeSessionId: "runtime_session_codex",
      runtimeThreadId: "thread_codex",
    });
    expect(
      database
        .prepare(
          `SELECT sequence, turn_id AS turnId, input_text AS inputText,
            response_text AS responseText
           FROM session_turns WHERE turn_id = 'turn_codex'`,
        )
        .get(),
    ).toEqual({
      inputText: "legacy input",
      responseText: "legacy output",
      sequence: 9,
      turnId: "turn_codex",
    });
    expect(
      database
        .prepare(
          `SELECT sequence, permit_id AS permitId, owner_kind AS ownerKind,
            state, terminal_reason AS terminalReason
           FROM pi_rpc_authorization_permits WHERE permit_id = 'permit_probe'`,
        )
        .get(),
    ).toEqual({
      ownerKind: "pi-rpc-probe",
      permitId: "permit_probe",
      sequence: 11,
      state: "terminal",
      terminalReason: "completed",
    });
    expect(
      database
        .prepare(
          `SELECT name, seq FROM sqlite_sequence
           WHERE name IN (
             'sessions', 'session_turns', 'pi_rpc_authorization_permits'
           ) ORDER BY name`,
        )
        .all(),
    ).toEqual([
      { name: "pi_rpc_authorization_permits", seq: 29 },
      { name: "session_turns", seq: 37 },
      { name: "sessions", seq: 31 },
    ]);

    addReceipt(database, "command_activate_pi");
    database.exec(`
      INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (
        'session_pi', 'workspace_one', 1, 'pi', 'pi-rpc', 'starting', 2,
        '${recordedAt}', '${recordedAt}'
      );
      INSERT INTO session_runtime_activations(
        session_id, command_id, runtime, profile, status, working_directory,
        created_at, updated_at
      ) VALUES (
        'session_pi', 'command_activate_pi', 'pi', 'pi-rpc', 'queued',
        '/tmp/workspace-one', '${recordedAt}', '${recordedAt}'
      );
    `);
    expect(
      database
        .prepare(
          "SELECT runtime, profile FROM sessions WHERE session_id = 'session_pi'",
        )
        .get(),
    ).toEqual({ profile: "pi-rpc", runtime: "pi" });
    expect(() => {
      database.exec(`
        INSERT INTO sessions(
          session_id, workspace_id, workspace_revision, runtime, profile,
          state, revision, created_at, updated_at
        ) VALUES (
          'session_bad_profile', 'workspace_one', 1, 'pi', 'codex', 'idle', 1,
          '${recordedAt}', '${recordedAt}'
        );
      `);
    }).toThrow();

    database.exec(`
      INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (
        'session_pi_unactivated', 'workspace_one', 1, 'pi', 'pi-rpc', 'idle',
        1, '${recordedAt}', '${recordedAt}'
      );
    `);
    addReceipt(database, "command_activate_mismatch");
    expect(() => {
      database.exec(`
        INSERT INTO session_runtime_activations(
          session_id, command_id, runtime, profile, status, working_directory,
          created_at, updated_at
        ) VALUES (
          'session_pi_unactivated', 'command_activate_mismatch', 'codex',
          'codex',
          'queued', '/tmp/workspace-one', '${recordedAt}', '${recordedAt}'
        );
      `);
    }).toThrow();

    addPiSessionPermit(database);
    expect(
      database
        .prepare(
          `SELECT sequence, owner_kind AS ownerKind
           FROM pi_rpc_authorization_permits
           WHERE permit_id = 'permit_session_5'`,
        )
        .get(),
    ).toEqual({ ownerKind: "pi-rpc-session", sequence: 30 });
    expect(() => {
      addPiSessionPermit(database, 404);
    }).toThrow();
    expect(() => {
      database.exec(`
        INSERT INTO pi_rpc_authorization_permits(
          permit_id, integration, authorization_revision, owner_kind,
          scope_command_id, runtime_session_id, interpreter_sha256,
          entry_sha256, closure_sha256, adapter_version,
          conversation_policy_revision, vouch_policy_revision, fence_id,
          state, issued_at, issued_at_ms, expires_at, expires_at_ms
        ) VALUES (
          'permit_bad_owner', 'pi-rpc', 5, 'pi-rpc-admin', 'scope_bad_owner',
          'runtime_bad_owner', '${interpreterSha256}', '${entrySha256}',
          '${closureSha256}', '1.0.0', 'conversation-v1', 'vouch-v1',
          'fence_bad_owner', 'issued', '${recordedAt}', 4000,
          '2026-08-17T20:00:06.000Z', 6000
        );
      `);
    }).toThrow();

    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_schema
           WHERE type = 'index' AND name IN (
             'sessions_workspace_sequence',
             'session_runtime_activations_status',
             'session_turns_session_sequence',
             'session_turns_state_sequence',
             'session_turns_one_active_per_session',
             'pi_rpc_authorization_permits_unsettled'
           ) ORDER BY name`,
        )
        .all(),
    ).toEqual([
      { name: "pi_rpc_authorization_permits_unsettled" },
      { name: "session_runtime_activations_status" },
      { name: "session_turns_one_active_per_session" },
      { name: "session_turns_session_sequence" },
      { name: "session_turns_state_sequence" },
      { name: "sessions_workspace_sequence" },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(readPragmaString(database, "PRAGMA quick_check(1)")).toBe("ok");
    database.close();
  });
});
