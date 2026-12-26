import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";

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

/**
 * The `triggers` columns today's Session code reads and writes, for a test
 * that seeds real Sessions in a store below the migration that creates the
 * table (v145). The test drops it before that migration runs.
 */
export const seedTriggersTableSql = `CREATE TABLE triggers(
  trigger_id TEXT PRIMARY KEY, session_id TEXT, project_id TEXT,
  source TEXT, target_key TEXT, target_json TEXT, topics_json TEXT,
  schedule_json TEXT, delivery TEXT, origin TEXT, created_by TEXT,
  note TEXT, max_fires INTEGER, fires_used INTEGER DEFAULT 0,
  expires_at TEXT, next_due_at TEXT, state TEXT, state_reason TEXT,
  created_at TEXT, updated_at TEXT);
`;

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

/**
 * The byte copy of a database that the pinned Node runtime offers. The
 * installed type definitions do not declare the two methods yet.
 */
type ByteCopies = DatabaseSync & {
  readonly deserialize: (bytes: Uint8Array) => void;
  readonly serialize: () => Uint8Array;
};

const openInMemory = (): ByteCopies =>
  new DatabaseSync(":memory:") as ByteCopies;

// Running every migration takes about a third of a second, and most storage
// tests open a database per test. Vitest loads this module once per test
// file, so one file migrates one database (per migration time) and every
// caller opens its own copy of those bytes: no test sees another test's rows.
const migrated = new Map<string, Uint8Array>();

const migrate = (appliedAt: string): Uint8Array => {
  const database = openInMemory();
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, appliedAt);
  const bytes = database.serialize();
  database.close();
  migrated.set(appliedAt, bytes);
  return bytes;
};

const nodeIdGuard = "event_journal_node_id_fixed";

// Two migrations give a database its own identity: a random journal epoch
// (v069) and a random node ID (v071). Copies must not share them, so each
// copy draws new ones the way those migrations do. A trigger keeps the node
// ID from changing; the copy gets the trigger back with the migration's text.
const renewIdentity = (database: DatabaseSync): void => {
  const guard = database
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?",
    )
    .get(nodeIdGuard)?.sql;
  if (typeof guard !== "string") {
    throw new TypeError(
      `The test database has no ${nodeIdGuard} trigger to restore.`,
    );
  }
  database.exec(`
    DROP TRIGGER ${nodeIdGuard};
    UPDATE event_journal_meta SET
      epoch = lower(hex(randomblob(16))),
      node_id = 'node_' || lower(hex(randomblob(16)));
    ${guard};
  `);
};

/** A new in-memory database at the latest schema, as `applyMigrations` leaves an empty one. */
export const makeMigratedTestDatabase = (appliedAt: string): DatabaseSync => {
  const database = openInMemory();
  database.deserialize(migrated.get(appliedAt) ?? migrate(appliedAt));
  // The bytes do not hold a connection's settings; a Node that reopens its
  // database sets them the same way.
  configureDatabase(database);
  renewIdentity(database);
  return database;
};

/**
 * A new database file at `path` at the latest schema, as `applyMigrations`
 * leaves an empty file, opened and configured the way a Node opens it.
 *
 * `path` must not exist, so a test that reopens a file opens it directly
 * instead of calling this a second time. The mode is the one SQLite gives a
 * file it creates, so the umask treats both alike.
 */
export const makeMigratedTestDatabaseFile = (
  path: string,
  appliedAt: string,
): DatabaseSync => {
  writeFileSync(path, migrated.get(appliedAt) ?? migrate(appliedAt), {
    flag: "wx",
    mode: 0o644,
  });
  const database = new DatabaseSync(path);
  configureDatabase(database);
  renewIdentity(database);
  return database;
};

export const makeSessionTestDatabase = (): DatabaseSync => {
  const database = makeMigratedTestDatabase(sessionTestRecordedAt);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  return database;
};

/**
 * Lets reads of `table` meet rows that its STRICT types, NOT NULL and CHECK
 * constraints refuse to store, as a corrupt file holds them. A TEMP copy
 * without those constraints shadows the table for every statement that names
 * it, and the stored table stays unchanged. Edit the copy as `temp.<table>`.
 */
export const shadowTableWithLooseCopy = (
  database: DatabaseSync,
  table: string,
): void => {
  database.exec(`CREATE TEMP TABLE ${table} AS SELECT * FROM main.${table}`);
};
