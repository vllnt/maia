import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-20T00:00:00.000Z";

const makeVersionFifteenDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 15, recordedAt);
  database.exec(`
    INSERT INTO projects(project_id, name, revision, created_at, updated_at)
    VALUES ('project_execution', 'Execution', 1, '${recordedAt}', '${recordedAt}');

    INSERT INTO repositories(
      repository_id, project_id, name, location_id, root_path, root_path_key,
      root_device, root_inode, git_common_directory,
      git_common_directory_key, git_common_device, git_common_inode, vcs,
      revision, created_at, updated_at
    ) VALUES (
      'repository_execution', 'project_execution', 'Execution',
      'location_execution', '/code/execution', '/code/execution', '1', '2',
      '/code/execution/.git', '/code/execution/.git', '1', '3', 'git', 1,
      '${recordedAt}', '${recordedAt}'
    );

    INSERT INTO workspaces(
      workspace_id, project_id, name, kind, state, revision,
      created_at, updated_at
    ) VALUES (
      'workspace_execution', 'project_execution', 'main', 'local-main',
      'ready', 1, '${recordedAt}', '${recordedAt}'
    );

    INSERT INTO workspace_checkouts(
      checkout_id, workspace_id, repository_id, role, location_id, path,
      path_key, checkout_mode, branch, base_revision, head_revision, dirty,
      ownership_kind, cleanup_policy, creation_receipt_id, state, revision,
      created_at, updated_at
    ) VALUES (
      'checkout_execution', 'workspace_execution', 'repository_execution',
      'primary', 'location_execution', '/code/execution', '/code/execution',
      'canonical', 'main', '${"0".repeat(40)}', '${"0".repeat(40)}', 0,
      'canonical', 'never', NULL, 'ready', 1, '${recordedAt}', '${recordedAt}'
    );

    INSERT INTO execution_instances(
      instance_id, workspace_id, checkout_id, root_path, profile_id,
      provider_id, state, unavailable_reason, revision, created_at, updated_at
    ) VALUES (
      'exec_one', 'workspace_execution', 'checkout_execution',
      '/code/execution', 'execution_profile_local_host', 'provider_local_host',
      'folder-bound', 'registered_workspace_folder', 1,
      '${recordedAt}', '${recordedAt}'
    );
  `);
  return database;
};

const insertReceipt = (database: DatabaseSync): void => {
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, 'execution.command.run', ?, '{}', 0, ?,
        'actor_local_user', 'execution_instance', 'exec_one')`,
    )
    .run("command_run", "receipt_run", "0".repeat(64), recordedAt);
};

const insertPreparedOperation = (database: DatabaseSync): void => {
  database
    .prepare(
      `INSERT INTO execution_command_operations(
        operation_id, instance_id, command_id, executable, arguments_json,
        state, cleanup_state, instance_revision, revision, created_at,
        updated_at
      ) VALUES (
        'operation_run', 'exec_one', 'command_run', '/usr/bin/true', '[]',
        'prepared', 'pending', 2, 1, ?, ?
      )`,
    )
    .run(recordedAt, recordedAt);
};

describe("schema-v16 execution command operation migration", () => {
  it("rolls an interrupted migration back to the complete v15 schema", () => {
    const database = makeVersionFifteenDatabase();
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 16) throw new Error("v16 migration interrupted");
        },
        appliedAt: recordedAt,
        database,
        targetVersion: 16,
      });
    }).toThrow(/v16 migration interrupted/u);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(15);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v15");
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'execution_command_operations'",
        )
        .get(),
    ).toBeUndefined();
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("preserves instances and admits only consistent durable operation rows", () => {
    const database = makeVersionFifteenDatabase();
    applyMigrations(database, 16, recordedAt);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(16);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v16");
    expect(
      database
        .prepare(
          `SELECT revision FROM aggregate_revisions
           WHERE aggregate_type = 'execution_instance' AND aggregate_id = 'exec_one'`,
        )
        .get(),
    ).toEqual({ revision: 1 });
    expect(
      database
        .prepare(
          "UPDATE execution_instances SET revision = 2 WHERE instance_id = 'exec_one'",
        )
        .run().changes,
    ).toBe(1);

    insertReceipt(database);
    insertPreparedOperation(database);
    expect(
      database
        .prepare(
          `SELECT state, cleanup_state AS cleanup
           FROM execution_command_operations WHERE operation_id = 'operation_run'`,
        )
        .get(),
    ).toEqual({ cleanup: "pending", state: "prepared" });
    expect(() => {
      database
        .prepare(
          `UPDATE execution_command_operations
           SET state = 'succeeded' WHERE operation_id = 'operation_run'`,
        )
        .run();
    }).toThrow();
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
