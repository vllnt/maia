import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-22T00:00:00.000Z";

const makeVersionTwentyDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 20, recordedAt);
  return database;
};

const tableExists = (database: DatabaseSync, name: string): boolean =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

const profileExists = (database: DatabaseSync): boolean =>
  database
    .prepare(
      "SELECT profile_id FROM execution_profiles WHERE profile_id = 'execution_profile_local_worktree'",
    )
    .get() !== undefined;

describe("schema-v21 local-worktree ledger migration", () => {
  it("rolls an interrupted migration back to v20", () => {
    const database = makeVersionTwentyDatabase();
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 21) throw new Error("v21 migration interrupted");
        },
        appliedAt: recordedAt,
        database,
        targetVersion: 21,
      });
    }).toThrow(/v21 migration interrupted/u);
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(20);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v20");
    expect(profileExists(database)).toBe(false);
    expect(tableExists(database, "execution_worktree_operations")).toBe(false);
    database.close();
  });

  it("adds the worktree profile, exact ledgers, and no fabricated instances", () => {
    const database = makeVersionTwentyDatabase();
    applyMigrations(database, 21, recordedAt);

    expect(readSchemaTag(database)).toBe("maia.node-storage/v21");
    expect(profileExists(database)).toBe(true);
    expect(
      database
        .prepare(
          `SELECT profile_id AS profileId, ordinal
           FROM execution_placement_policy_profiles
           WHERE policy_id = 'placement_policy_local_default'
           ORDER BY ordinal`,
        )
        .all(),
    ).toEqual([
      { ordinal: 0, profileId: "execution_profile_local_host" },
      { ordinal: 1, profileId: "execution_profile_local_worktree" },
    ]);
    expect(
      [
        "execution_worktree_operations",
        "execution_worktree_identities",
        "execution_worktree_checkpoint_operations",
        "execution_worktree_checkpoints",
      ].every((name) => tableExists(database, name)),
    ).toBe(true);
    expect(
      database
        .prepare("SELECT count(*) AS count FROM execution_instances")
        .get(),
    ).toEqual({ count: 0 });
    expect(
      database
        .prepare("SELECT count(*) AS count FROM execution_worktree_operations")
        .get(),
    ).toEqual({ count: 0 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("rejects malformed operation and checkpoint authority rows", () => {
    const database = makeVersionTwentyDatabase();
    applyMigrations(database, 21, recordedAt);
    database
      .prepare(
        `INSERT INTO command_receipts(
          command_id, receipt_id, method, request_digest, result_json,
          event_cursor, created_at, actor_id, target_type, target_id
        ) VALUES (?, ?, ?, ?, '{}', 0, ?, 'actor_local_user', 'workspace', ?)`,
      )
      .run(
        "command_worktree_21",
        "receipt_worktree_21",
        "execution.worktree.create",
        "a".repeat(64),
        recordedAt,
        "workspace_worktree_21",
      );

    expect(() =>
      database
        .prepare(
          `INSERT INTO execution_worktree_operations(
            operation_id, command_id, operation_kind, workspace_id,
            workspace_revision, checkout_id, repository_id, project_id,
            planned_path, planned_path_key, branch, base_revision,
            ownership_kind, expected_git_common_directory,
            expected_git_common_device, expected_git_common_inode,
            state, cleanup_state, failure_reason, revision, created_at, updated_at
          ) VALUES (
            'operation_worktree_21', 'command_worktree_21', 'create',
            'workspace_worktree_21', 1, 'checkout_worktree_21',
            'repository_worktree_21', 'project_worktree_21', '/tmp/worktree',
            '/tmp/worktree', 'maia/worktree', ?, 'maia-created', '/tmp/.git',
            '1', '2', 'succeeded', 'pending', NULL, 1, ?, ?
          )`,
        )
        .run("b".repeat(40), recordedAt, recordedAt),
    ).toThrow();

    expect(() =>
      database
        .prepare(
          `INSERT INTO execution_worktree_checkpoints(
            checkpoint_id, operation_id, instance_id, workspace_id,
            repository_id, source_revision, checkpoint_kind, content_digest,
            byte_length, revision, created_at
          ) VALUES (
            'checkpoint_bad', 'operation_missing', 'instance_bad',
            'workspace_bad', 'repository_bad', ?, 'clean-git', ?, 1048577, 1, ?
          )`,
        )
        .run("c".repeat(40), `sha256:${"d".repeat(64)}`, recordedAt),
    ).toThrow();
    database.close();
  });
});
