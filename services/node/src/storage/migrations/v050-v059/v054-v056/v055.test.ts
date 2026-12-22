import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const insertWorktree = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      `INSERT INTO session_worktrees(session_id, source_workspace_id, base_ref,
         base_revision, branch, copied_paths_json, setup_state, state,
         created_at, updated_at)
       VALUES (?, 'workspace_1', 'main', ?, 'maia/workspace_2', '[]', 'none',
         'active', ?, ?)`,
    )
    .run(sessionId, "a".repeat(40), now, now);

const workerSkills = (database: DatabaseSync, sessionId: string): unknown =>
  database
    .prepare(
      "SELECT worker_skills_json AS skills FROM session_worktrees WHERE session_id = ?",
    )
    .get(sessionId)?.skills;

describe("migration 55: worker Skills of coding Sessions", () => {
  it("gives a worktree created before it an empty list, to fill at its next launch", () => {
    const database = openAt(54);
    insertWorktree(database, "session_before");
    applyMigrations(database, 55, now);
    expect(workerSkills(database, "session_before")).toBe("[]");
  });

  it("keeps NULL for a Project that turned them off and refuses anything but a bounded array", () => {
    const database = openAt(55);
    insertWorktree(database, "session_1");
    const update = (value: string) =>
      database
        .prepare(
          "UPDATE session_worktrees SET worker_skills_json = ? WHERE session_id = 'session_1'",
        )
        .run(value);
    database
      .prepare(
        "UPDATE session_worktrees SET worker_skills_json = NULL WHERE session_id = 'session_1'",
      )
      .run();
    expect(workerSkills(database, "session_1")).toBeNull();
    update('[{"digest":"c","name":"maia-worker"}]');
    expect(() => update('{"name":"maia-worker"}')).toThrow();
    expect(() => update("not json")).toThrow();
    expect(() => update(`["${"x".repeat(4096)}"]`)).toThrow();
  });
});
