import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  claimPreparedExecutionWorktreeOperation,
  prepareExecutionWorktreeCreate,
  settleExecutionWorktreeOperation,
} from "../../../../execution/storage/index.js";
import { seedSessionTestProject } from "../../../../testing/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 157;
const now = "2026-12-15T10:00:00.000Z";
const rootPath = "/tmp/maia-v157-repository";
const gitCommonDirectory = `${rootPath}/.git`;

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  seedSessionTestProject(database, "project_v157", { recordedAt: now });
  database
    .prepare(
      `INSERT INTO repositories(
        repository_id, project_id, name, location_id, root_path, root_path_key,
        root_device, root_inode, git_common_directory,
        git_common_directory_key, git_common_device, git_common_inode,
        vcs, revision, created_at, updated_at
      ) VALUES ('repository_v157', 'project_v157', 'Repository',
        'location_v157', ?, ?, '1', '2', ?, ?, '1', '3', 'git', 1, ?, ?)`,
    )
    .run(rootPath, rootPath, gitCommonDirectory, gitCommonDirectory, now, now);
  return database;
};

/** Settles one claimed operation with the folder identity every worktree here gets. */
const settle = (database: DatabaseSync, operationId: string) => {
  const claim = claimPreparedExecutionWorktreeOperation(
    database,
    operationId,
    now,
  );
  if (claim.kind !== "claimed") throw new Error("Not claimed.");
  return settleExecutionWorktreeOperation(database, {
    operationId,
    recordedAt: now,
    settlement: {
      identity: {
        branch: claim.launch.branch,
        dirty: false,
        gitCommonDirectory,
        gitCommonDirectoryIdentity: { device: 1n, inode: 3n },
        gitDirectory: `${gitCommonDirectory}/worktrees/${operationId}`,
        gitDirectoryIdentity: { device: 1n, inode: 5n },
        headRevision: "a".repeat(40),
        rootIdentity: { device: 1n, inode: 4n },
        rootPath: claim.launch.plannedPath,
      },
      state: "succeeded",
    },
  });
};

const createWorktree = (database: DatabaseSync, commandId: string) => {
  const parameters = {
    baseRevision: "a".repeat(40),
    commandId,
    expectedProjectRevision: "1",
    kind: "git-worktree" as const,
    projectId: "project_v157",
    repositoryId: "repository_v157",
  };
  const prepared = prepareExecutionWorktreeCreate(database, {
    parameters,
    recordedAt: now,
    requestDigest: digest(parameters),
  });
  settle(database, prepared.operation.id);
  return prepared.workspace.id;
};

/** The terminal state a removal settles a worktree's identity into. */
const markRemoved = (database: DatabaseSync, workspaceId: string) =>
  database
    .prepare(
      `UPDATE execution_worktree_identities SET lifecycle_state = 'removed'
       WHERE workspace_id = ?`,
    )
    .run(workspaceId);

const identities = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT * FROM execution_worktree_identities ORDER BY workspace_id",
    )
    .all();

describe(`migration ${String(VERSION)} live worktree identities`, () => {
  it("keeps every identity and lets a new worktree take a removed one's inodes", () => {
    using database = openAt(VERSION - 1);
    markRemoved(database, createWorktree(database, "command_first"));
    expect(() => createWorktree(database, "command_before")).toThrow(
      /UNIQUE constraint failed/u,
    );
    const before = identities(database);
    expect(storageCompatibilityOf(database).verdict).toBe("migrates");
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
    expect(identities(database)).toEqual(before);
    createWorktree(database, "command_after");
    expect(
      database
        .prepare(
          `SELECT lifecycle_state AS state FROM execution_worktree_identities
           ORDER BY lifecycle_state`,
        )
        .all(),
    ).toEqual([{ state: "ready" }, { state: "removed" }]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("still refuses two live worktrees in one folder identity", () => {
    using database = openAt(VERSION);
    createWorktree(database, "command_first");
    expect(() => createWorktree(database, "command_second")).toThrow(
      /UNIQUE constraint failed: execution_worktree_identities\./u,
    );
  });
});
