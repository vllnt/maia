import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-18T00:00:00.000Z";

const makeVersionFourteenDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 14, recordedAt);
  database.exec(`
    INSERT INTO projects(
      project_id, name, revision, created_at, updated_at
    ) VALUES ('project_execution', 'Execution', 1, '${recordedAt}', '${recordedAt}');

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
  `);
  return database;
};

const insertInstance = (database: DatabaseSync, instanceId: string): void => {
  database
    .prepare(
      `INSERT INTO execution_instances(
        instance_id, workspace_id, checkout_id, root_path, profile_id,
        provider_id, state, unavailable_reason, revision, created_at,
        updated_at
      ) VALUES (
        ?, 'workspace_execution', 'checkout_execution', '/code/execution',
        'execution_profile_local_host', 'provider_local_host', 'folder-bound',
        'registered_workspace_folder', 1, ?, ?
      )`,
    )
    .run(instanceId, recordedAt, recordedAt);
};

describe("schema-v15 execution instance folder bind migration", () => {
  it("rolls an interrupted migration back to the complete v14 schema", () => {
    const database = makeVersionFourteenDatabase();
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 15) throw new Error("v15 migration interrupted");
        },
        appliedAt: recordedAt,
        database,
        targetVersion: 15,
      });
    }).toThrow(/v15 migration interrupted/u);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(14);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v14");
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'execution_instances'",
        )
        .get(),
    ).toBeUndefined();
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("preserves v14 rows and enforces one folder-bound instance per workspace", () => {
    const database = makeVersionFourteenDatabase();
    applyMigrations(database, 15, recordedAt);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(15);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v15");
    expect(
      database
        .prepare("SELECT name FROM projects WHERE project_id = ?")
        .get("project_execution"),
    ).toEqual({ name: "Execution" });
    insertInstance(database, "exec_one");
    expect(
      database
        .prepare(
          `SELECT workspace_id AS workspaceId, state
           FROM execution_instances WHERE instance_id = 'exec_one'`,
        )
        .get(),
    ).toEqual({ state: "folder-bound", workspaceId: "workspace_execution" });
    expect(() => {
      insertInstance(database, "exec_two");
    }).toThrow();
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
