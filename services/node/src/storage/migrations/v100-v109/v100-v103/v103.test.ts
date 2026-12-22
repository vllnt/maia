import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { insertSession } from "../../../../testing/port-lease-database.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-23T10:00:00.000Z";
const digest = "a".repeat(64);
const constraint = /CHECK constraint failed/u;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const approve = (
  database: DatabaseSync,
  values: { readonly digest: string; readonly workspaceId: string },
): void => {
  database
    .prepare(
      `INSERT INTO session_worktree_setup_approvals(
         source_workspace_id, setup_digest, approved_by, command_id, approved_at
       ) VALUES (?, ?, 'actor_local_user', 'command_approve', ?)`,
    )
    .run(values.workspaceId, values.digest, now);
};

const insertWorktree = (database: DatabaseSync, sessionId: string): void => {
  database
    .prepare(
      `INSERT INTO session_worktrees(session_id, source_workspace_id, base_ref,
         base_revision, branch, copied_paths_json, setup_command_json,
         setup_state, state, created_at, updated_at)
       VALUES (?, 'workspace_ports', 'main', ?, 'maia/workspace_2', '[]',
         '["/bin/sh","scripts/setup.sh"]', 'pending', 'active', ?, ?)`,
    )
    .run(sessionId, "a".repeat(40), now, now);
};

const setupDigestOf = (database: DatabaseSync, sessionId: string): unknown =>
  database
    .prepare(
      "SELECT setup_digest AS digest FROM session_worktrees WHERE session_id = ?",
    )
    .get(sessionId)?.digest;

describe("migration v103 (Project setup approvals)", () => {
  it("adds the approvals table and leaves every earlier table as it was", () => {
    const before = openAt(102);
    insertSession(before, "session_setup");
    expect(() => {
      approve(before, { digest, workspaceId: "workspace_ports" });
    }).toThrow(/no such table/u);
    const after = openAt(103);
    insertSession(after, "session_setup");
    approve(after, { digest, workspaceId: "workspace_ports" });
    expect(
      after
        .prepare(
          "SELECT source_workspace_id AS id, setup_digest AS digest FROM session_worktree_setup_approvals",
        )
        .all(),
    ).toEqual([{ digest, id: "workspace_ports" }]);
  });

  it("holds one digest of 64 hex digits for a Workspace that exists", () => {
    const database = openAt(103);
    insertSession(database, "session_setup");
    ["A".repeat(64), "a".repeat(63), `${"a".repeat(63)}g`, ""].forEach(
      (invalid) => {
        expect(() => {
          approve(database, {
            digest: invalid,
            workspaceId: "workspace_ports",
          });
        }).toThrow(constraint);
      },
    );
    expect(() => {
      approve(database, { digest, workspaceId: "workspace_missing" });
    }).toThrow(/FOREIGN KEY constraint failed/u);
    approve(database, { digest, workspaceId: "workspace_ports" });
    expect(() => {
      approve(database, { digest, workspaceId: "workspace_ports" });
    }).toThrow(/UNIQUE constraint failed/u);
  });

  it("replaces an approval with a new digest, and never moves or deletes it", () => {
    const database = openAt(103);
    insertSession(database, "session_setup");
    approve(database, { digest, workspaceId: "workspace_ports" });
    const replacement = "b".repeat(64);
    database
      .prepare(
        "UPDATE session_worktree_setup_approvals SET setup_digest = ? WHERE source_workspace_id = 'workspace_ports'",
      )
      .run(replacement);
    expect(
      database
        .prepare(
          "SELECT setup_digest AS digest FROM session_worktree_setup_approvals",
        )
        .get(),
    ).toEqual({ digest: replacement });
    expect(() => {
      database.exec(
        "UPDATE session_worktree_setup_approvals SET source_workspace_id = 'workspace_other'",
      );
    }).toThrow(/keeps its Workspace/u);
    expect(() => {
      database.exec("DELETE FROM session_worktree_setup_approvals");
    }).toThrow(/replaced, never deleted/u);
  });

  it("keeps the digest of the script that ran with a Session's setup result, a digest or none", () => {
    const database = openAt(103);
    database.exec("PRAGMA foreign_keys = OFF");
    insertWorktree(database, "session_setup");
    expect(setupDigestOf(database, "session_setup")).toBeNull();
    const record = (value: string): void => {
      database
        .prepare(
          "UPDATE session_worktrees SET setup_digest = ? WHERE session_id = 'session_setup'",
        )
        .run(value);
    };
    record(digest);
    expect(setupDigestOf(database, "session_setup")).toBe(digest);
    ["A".repeat(64), "a".repeat(63), `${"a".repeat(63)}g`, ""].forEach(
      (invalid) => {
        expect(() => {
          record(invalid);
        }).toThrow(constraint);
      },
    );
    expect(setupDigestOf(database, "session_setup")).toBe(digest);
  });

  it("gives a worktree created before it no digest", () => {
    const before = openAt(102);
    before.exec("PRAGMA foreign_keys = OFF");
    insertWorktree(before, "session_before");
    applyMigrations(before, 103, now);
    expect(setupDigestOf(before, "session_before")).toBeNull();
  });
});
