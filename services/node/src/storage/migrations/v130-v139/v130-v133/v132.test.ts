import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 132;
const now = "2026-12-05T10:00:00.000Z";

/** A store at `version`, foreign keys off so a worktree row needs no Session. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const insertWorktree = (
  database: DatabaseSync,
  sessionId: string,
  state: "archived" | "removed",
) =>
  database
    .prepare(
      `INSERT INTO session_worktrees(session_id, source_workspace_id, base_ref,
        base_revision, branch, copied_paths_json, setup_state, state, snapshot,
        branch_revision, prune_after, cleanup_operation_id, created_at,
        updated_at)
      VALUES (?, 'workspace_x', 'main', ?, ?, '[]', 'none', ?, 'committed', ?,
        ?, NULLIF(?, ''), ?, ?)`,
    )
    .run(
      sessionId,
      "a".repeat(40),
      `maia/${sessionId}`,
      state,
      "b".repeat(40),
      now,
      state === "removed" ? "operation_x" : "",
      now,
      now,
    );

/** Restores the worktree as `session.unarchive` does: active, with no archive fields. */
const restore = (database: DatabaseSync, sessionId: string): string => {
  try {
    database
      .prepare(
        `UPDATE session_worktrees SET state = 'active', snapshot = NULL,
          branch_revision = NULL, prune_after = NULL WHERE session_id = ?`,
      )
      .run(sessionId);
    return "restored";
  } catch {
    return "refused";
  }
};

describe(`migration ${String(VERSION)} worktree restore`, () => {
  it("refused archived to active before it", () => {
    const database = openAt(VERSION - 1);
    insertWorktree(database, "session_a", "archived");
    expect(restore(database, "session_a")).toBe("refused");
    database.close();
  });

  it("restores an archived worktree, never a removed one", () => {
    const database = openAt(VERSION - 1);
    insertWorktree(database, "session_a", "archived");
    insertWorktree(database, "session_r", "removed");
    applyMigrations(database, VERSION, now);
    expect([
      restore(database, "session_a"),
      restore(database, "session_r"),
    ]).toEqual(["restored", "refused"]);
    expect(
      database
        .prepare("SELECT state FROM session_worktrees WHERE session_id = ?")
        .get("session_a")?.state,
    ).toBe("active");
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
    database.close();
  });
});
