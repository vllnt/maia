import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-29T10:00:00.000Z";
const revision = "b".repeat(40);

const open = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 34, at);
  database.exec(`
    INSERT INTO projects(project_id, name, revision, created_at, updated_at)
      VALUES ('project_01', 'First', 1, '${at}', '${at}');
    INSERT INTO workspaces(workspace_id, project_id, name, kind, state,
        revision, created_at, updated_at)
      VALUES ('workspace_01', 'project_01', 'First', 'local-main', 'ready', 1,
        '${at}', '${at}');
    INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
        profile, state, revision, created_at, updated_at)
      VALUES ('session_01', 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1,
        '${at}', '${at}');
  `);
  applyMigrations(database, 48, at);
  return database;
};

describe("migration 48: Session worktrees", () => {
  it("moves a worktree record forward only and keeps it", () => {
    const database = open();
    database
      .prepare(
        `INSERT INTO session_worktrees(session_id, source_workspace_id,
           base_ref, base_revision, branch, copied_paths_json,
           setup_command_json, setup_state, state, created_at, updated_at)
         VALUES ('session_01', 'workspace_01', 'main', ?, 'maia/session-01',
           '[]', NULL, 'none', 'active', ?, ?)`,
      )
      .run(revision, at, at);
    database
      .prepare(
        `UPDATE session_worktrees SET state = 'archived', snapshot = 'clean',
           branch_revision = ?, prune_after = ?`,
      )
      .run(revision, at);
    expect(() => {
      database.exec(`UPDATE session_worktrees SET state = 'active',
        snapshot = NULL, branch_revision = NULL, prune_after = NULL`);
    }).toThrow(/only moves forward/u);
    expect(() => {
      database.exec("UPDATE session_worktrees SET branch = 'maia/other'");
    }).toThrow(/immutable/u);
    expect(() => {
      database.exec("DELETE FROM session_worktrees");
    }).toThrow(/are kept/u);
    database.close();
  });
});
