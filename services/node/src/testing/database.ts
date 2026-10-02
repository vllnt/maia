import { DatabaseSync } from "node:sqlite";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/migrations.js";

export const sessionTestRecordedAt = "2026-08-10T08:00:00.000Z";

export const seedSessionTestProject = (
  database: DatabaseSync,
  projectId: string,
  {
    name = "Project",
    recordedAt = sessionTestRecordedAt,
  }: {
    readonly name?: string;
    readonly recordedAt?: string;
  } = {},
): void => {
  const containerId = `container_${projectId.slice(8)}`;
  database
    .prepare(
      `INSERT OR IGNORE INTO containers(container_id, name, revision, created_at, updated_at)
    VALUES (?, ?, 1, ?, ?)`,
    )
    .run(containerId, name, recordedAt, recordedAt);
  database
    .prepare(
      `INSERT OR IGNORE INTO projects(
        project_id, name, revision, created_at, updated_at, container_id
      ) VALUES (?, ?, 1, ?, ?, ?)`,
    )
    .run(projectId, name, recordedAt, recordedAt, containerId);
};

export const seedSessionTestWorkspace = (
  database: DatabaseSync,
  input: {
    readonly projectId: string;
    readonly revision: bigint;
    readonly workspaceId: string;
  },
): void => {
  seedSessionTestProject(database, input.projectId);
  database
    .prepare(
      `INSERT INTO workspaces(
        workspace_id, project_id, name, kind, state, revision,
        created_at, updated_at
      ) VALUES (?, ?, 'main', 'local-main', 'ready', ?, ?, ?)`,
    )
    .run(
      input.workspaceId,
      input.projectId,
      input.revision,
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
};

const seedSessionTestRepository = (
  database: DatabaseSync,
  path: string,
): void => {
  database
    .prepare(
      `INSERT INTO repositories(
        repository_id, project_id, name, location_id,
        root_path, root_path_key, root_device, root_inode,
        git_common_directory, git_common_directory_key,
        git_common_device, git_common_inode, vcs,
        revision, created_at, updated_at
      ) VALUES (
        'repository_session_test', 'project_01', 'Project',
        'repository_location_session_test', ?, ?, '1', '1', ?, ?, '2', '2',
        'git', 1, ?, ?
      )`,
    )
    .run(
      path,
      path,
      `${path}/.git`,
      `${path}/.git`,
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
};

const seedSessionTestCheckout = (
  database: DatabaseSync,
  input: { readonly path: string; readonly workspaceId: string },
): void => {
  database
    .prepare(
      `INSERT INTO workspace_checkouts(
        checkout_id, workspace_id, repository_id, role, location_id,
        path, path_key, checkout_mode, branch, base_revision, head_revision,
        dirty, ownership_kind, cleanup_policy, creation_receipt_id, state,
        revision, created_at, updated_at
      ) VALUES (
        'checkout_session_test', ?, 'repository_session_test', 'primary',
        'location_session_test', ?, ?, 'canonical', 'main',
        '0123456789012345678901234567890123456789',
        '0123456789012345678901234567890123456789', 0, 'canonical',
        'never', NULL, 'ready', 1, ?, ?
      )`,
    )
    .run(
      input.workspaceId,
      input.path,
      input.path,
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
};

export const seedSessionTestPrimaryCheckout = (
  database: DatabaseSync,
  input: { readonly path: string; readonly workspaceId: string },
): void => {
  seedSessionTestRepository(database, input.path);
  seedSessionTestCheckout(database, input);
};

export const makeSessionTestDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  return database;
};
