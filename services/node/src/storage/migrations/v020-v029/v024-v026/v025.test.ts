import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-09-02T22:00:00.000Z";

const seedWorkspace = (database: DatabaseSync): void => {
  database.exec(`
    INSERT INTO projects(project_id, name, revision, created_at, updated_at)
    VALUES ('project_24', 'Project 24', 1, '${recordedAt}', '${recordedAt}');
    INSERT INTO repositories(
      repository_id, project_id, name, location_id, root_path, root_path_key,
      root_device, root_inode, git_common_directory,
      git_common_directory_key, git_common_device, git_common_inode,
      vcs, revision, created_at, updated_at
    ) VALUES (
      'repository_24', 'project_24', 'Repository 24', 'location_24',
      '/repositories/24', '/repositories/24', '24', '1',
      '/repositories/24/.git', '/repositories/24/.git', '24', '2',
      'git', 1, '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO workspaces(
      workspace_id, project_id, name, kind, state, revision,
      created_at, updated_at
    ) VALUES (
      'workspace_24', 'project_24', 'main', 'local-main', 'ready', 1,
      '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO workspace_checkouts(
      checkout_id, workspace_id, repository_id, role, location_id, path,
      path_key, checkout_mode, branch, base_revision, head_revision, dirty,
      ownership_kind, cleanup_policy, creation_receipt_id, state, revision,
      created_at, updated_at
    ) VALUES (
      'checkout_24', 'workspace_24', 'repository_24', 'primary', 'location_24',
      '/repositories/24', '/repositories/24', 'canonical', 'main',
      '${"a".repeat(40)}', '${"a".repeat(40)}', 0, 'canonical', 'never',
      NULL, 'ready', 1, '${recordedAt}', '${recordedAt}'
    );
  `);
};

describe("schema-v25 multi-project Workspace context", () => {
  it("backfills deterministic primary membership, focus, and active context", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 24, recordedAt);
    seedWorkspace(database);
    applyMigrations(database, 25, recordedAt);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(25);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v25");
    expect(
      database
        .prepare(
          `SELECT workspace_id AS workspaceId, project_id AS projectId,
            repository_id AS repositoryId, created_at AS createdAt
           FROM workspace_memberships`,
        )
        .all(),
    ).toEqual([
      {
        createdAt: recordedAt,
        projectId: "project_24",
        repositoryId: "repository_24",
        workspaceId: "workspace_24",
      },
    ]);
    expect(
      database
        .prepare(
          `SELECT workspace_id AS workspaceId,
            selected_project_id AS selectedProjectId,
            selected_repository_id AS selectedRepositoryId,
            context_revision AS contextRevision, updated_at AS updatedAt
           FROM workspace_contexts`,
        )
        .all(),
    ).toEqual([
      {
        contextRevision: 1,
        selectedProjectId: "project_24",
        selectedRepositoryId: "repository_24",
        updatedAt: recordedAt,
        workspaceId: "workspace_24",
      },
    ]);
    expect(
      database
        .prepare(
          `SELECT singleton, workspace_id AS workspaceId,
            updated_at AS updatedAt FROM active_workspace_context`,
        )
        .all(),
    ).toEqual([
      { singleton: 1, updatedAt: recordedAt, workspaceId: "workspace_24" },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it.each(["missing-primary", "ownership-mismatch"] as const)(
    "rejects %s corruption and rolls the migration back",
    (corruption) => {
      const database = new DatabaseSync(":memory:");
      configureDatabase(database);
      applyMigrations(database, 24, recordedAt);
      seedWorkspace(database);
      if (corruption === "missing-primary") {
        database.prepare("DELETE FROM workspace_checkouts").run();
      } else {
        database
          .prepare(
            `INSERT INTO projects(
              project_id, name, revision, created_at, updated_at
            ) VALUES ('project_other', 'Other', 1, ?, ?)`,
          )
          .run(recordedAt, recordedAt);
        database
          .prepare(
            "UPDATE repositories SET project_id = 'project_other' WHERE repository_id = 'repository_24'",
          )
          .run();
      }

      expect(() => {
        applyMigrations(database, 25, recordedAt);
      }).toThrow();
      expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(24);
      expect(readSchemaTag(database)).toBe("maia.node-storage/v24");
      expect(
        database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name = 'workspace_contexts'",
          )
          .get(),
      ).toBeUndefined();
      database.close();
    },
  );
});
