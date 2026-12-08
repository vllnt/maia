import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  projectRegisterResultFromCommand,
  showWorkspace,
  workspaceAttachResultFromCommand,
} from "../../../project-workspace/storage/index.js";
import { findPersistedCommand } from "../../journal/index.js";
import { applyMigrations, configureDatabase } from "../../schema/index.js";

const at = "2026-12-08T12:00:00.000Z";
const sha = "a".repeat(40);

/** A folder as the Node stored it before the rename, under the old key. */
const folder = {
  baseRevision: sha,
  branch: "main",
  createdAt: at,
  dirty: false,
  headRevision: sha,
  id: "checkout_01",
  locationId: "location_01",
  mode: "canonical",
  ownership: { cleanup: "never", kind: "canonical" },
  repositoryId: "repository_01",
  revision: "1",
  role: "primary",
  schemaVersion: 1,
  state: "ready",
  updatedAt: at,
  workspaceId: "workspace_01",
};
const project = {
  createdAt: at,
  id: "project_01",
  name: "Maia",
  revision: "1",
  schemaVersion: 1,
  updatedAt: at,
};
const repository = {
  createdAt: at,
  id: "repository_01",
  locationId: "location_01",
  name: "Maia",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 1,
  updatedAt: at,
  vcs: "git",
};
const workspace = {
  createdAt: at,
  id: "workspace_01",
  kind: "local-main",
  name: "main",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 1,
  state: "ready",
  updatedAt: at,
};

/** The rows of one registered Project and one attachment, in the v149 shape. */
const seedOldShape = (database: DatabaseSync): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO containers(container_id, name, revision, created_at, updated_at)
       VALUES ('container_01', 'Home', 1, ?1, ?1)`,
    )
    .run(at);
  database
    .prepare(
      `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
       VALUES ('project_01', 'Maia', 1, ?1, ?1, 'container_01')`,
    )
    .run(at);
  database
    .prepare(
      `INSERT INTO repositories(repository_id, project_id, name, location_id,
         root_path, root_path_key, root_device, root_inode, git_common_directory,
         git_common_directory_key, git_common_device, git_common_inode, vcs,
         revision, created_at, updated_at)
       VALUES ('repository_01', 'project_01', 'Maia', 'location_01', '/repo',
         '/repo', '1', '2', '/repo/.git', '/repo/.git', '1', '3', 'git', 1, ?1, ?1)`,
    )
    .run(at);
  database
    .prepare(
      `INSERT INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at)
       VALUES ('workspace_01', 'project_01', 'main', 'local-main', 'ready', 1, ?1, ?1)`,
    )
    .run(at);
  database
    .prepare(
      `INSERT INTO workspace_checkouts(checkout_id, workspace_id, repository_id,
         role, location_id, path, path_key, checkout_mode, branch, base_revision,
         head_revision, dirty, ownership_kind, cleanup_policy, creation_receipt_id,
         state, revision, created_at, updated_at)
       VALUES ('checkout_01', 'workspace_01', 'repository_01', 'primary',
         'location_01', '/repo', '/repo', 'canonical', 'main', ?1, ?1, 0,
         'canonical', 'never', NULL, 'ready', 1, ?2, ?2)`,
    )
    .run(sha, at);
  const receipt = database.prepare(
    `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
       result_json, event_cursor, created_at, actor_id, target_type, target_id,
       aggregate_revision)
     VALUES (?, ?, ?, 'sha256:digest', ?, 1, ?, 'actor_local_user', ?, ?, ?)`,
  );
  receipt.run(
    "command_register",
    "receipt_register",
    "project.register",
    JSON.stringify({ checkout: folder, project, repository, workspace }),
    at,
    "project",
    "project_01",
    1,
  );
  receipt.run(
    "command_attach",
    "receipt_attach",
    "workspace.repository.attach",
    JSON.stringify({ checkout: folder, repository, workspace }),
    at,
    "workspace",
    "workspace_01",
    1,
  );
  database
    .prepare(
      `INSERT INTO domain_events(event_id, source, event_type, ts_ms, recorded_at,
         aggregate_type, aggregate_id, aggregate_sequence, command_id, payload_json)
       VALUES ('event_0123456789abcdef0123456789', 'node',
         'workspace.repository.attached', 0, ?, 'workspace', 'workspace_01', 1,
         'command_attach', ?)`,
    )
    .run(
      at,
      JSON.stringify({
        checkoutId: "checkout_01",
        repositoryId: "repository_01",
        workspaceId: "workspace_01",
      }),
    );
  database.exec("PRAGMA foreign_keys = ON");
};

const persisted = (
  database: DatabaseSync,
  commandId: string,
  method: string,
) => {
  const found = findPersistedCommand(database, {
    actorId: "actor_local_user",
    commandId,
    method,
    requestDigest: "sha256:digest",
  });
  if (found === undefined) throw new Error(`no receipt for ${commandId}`);
  return found;
};

const journalBytes = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT payload_bytes AS counted,
         (SELECT sum(length(CAST(payload_json AS BLOB))) FROM domain_events) AS actual
       FROM event_journal_meta`,
    )
    .get();

describe("migration 151 checkout folders", () => {
  it("renames the folder table and columns, and the new code reads old rows and receipts", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 150, at);
    seedOldShape(database);
    const before = journalBytes(database);
    expect(before?.counted).toBe(before?.actual);

    applyMigrations(database, 151, at);

    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_schema
           WHERE sql LIKE '%workspace_checkouts%' OR sql LIKE '%checkout\\_id%' ESCAPE '\\'
             OR sql LIKE '%checkout_mode%'`,
        )
        .all(),
    ).toEqual([]);
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_schema
           WHERE type = 'index' AND tbl_name = 'checkout_folders' AND sql IS NOT NULL
           ORDER BY name`,
        )
        .all()
        .map(({ name }) => name),
    ).toEqual([
      "checkout_folders_one_live_worktree_branch",
      "checkout_folders_one_primary",
      "checkout_folders_repository",
      "checkout_folders_workspace_sequence",
    ]);
    ["execution_instances", "execution_worktree_identities"].forEach(
      (table) => {
        expect(
          database.prepare(`PRAGMA foreign_key_list(${table})`).all(),
        ).toContainEqual(
          expect.objectContaining({
            from: "checkout_folder_id",
            table: "checkout_folders",
            to: "checkout_folder_id",
          }),
        );
      },
    );
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    expect(showWorkspace(database, "workspace_01").checkoutFolders).toEqual([
      expect.objectContaining({ id: "checkout_01", mode: "canonical" }),
    ]);
    expect(
      projectRegisterResultFromCommand(
        "command_register",
        persisted(database, "command_register", "project.register"),
      ).checkoutFolder,
    ).toEqual(folder);
    expect(
      workspaceAttachResultFromCommand(
        "command_attach",
        persisted(database, "command_attach", "workspace.repository.attach"),
      ).checkoutFolder,
    ).toEqual(folder);
    expect(
      database
        .prepare("SELECT payload_json AS payload FROM domain_events")
        .all()
        .map(({ payload }): unknown => JSON.parse(String(payload))),
    ).toEqual([
      {
        checkoutFolderId: "checkout_01",
        repositoryId: "repository_01",
        workspaceId: "workspace_01",
      },
    ]);
    const after = journalBytes(database);
    expect(after?.counted).toBe(after?.actual);
    expect(Number(after?.actual) - Number(before?.actual)).toBe(
      "Folder".length,
    );
    database.close();
  });
});
