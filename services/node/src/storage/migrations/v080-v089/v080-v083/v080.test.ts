import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { requireManagerSlot } from "../../../../session-guard/index.js";
import { insertSession } from "../../../../testing/port-lease-database.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-03T10:00:00.000Z";
const archivedAt = "2026-11-01T08:00:00.000Z";
const BASE_REVISION = "a".repeat(40);

const insertWorktree = (
  database: DatabaseSync,
  sessionId: string,
  state: "active" | "archived" | "removed",
): void => {
  const kept =
    state === "active"
      ? ["NULL", "NULL", "NULL", "NULL"]
      : [
          "'clean'",
          `'${BASE_REVISION}'`,
          "'2026-12-01T00:00:00.000Z'",
          state === "removed" ? "'operation_1'" : "NULL",
        ];
  database.exec(
    `INSERT INTO session_worktrees(session_id, source_workspace_id, base_ref, base_revision, branch, copied_paths_json, setup_state, state, snapshot, branch_revision, prune_after, cleanup_operation_id, created_at, updated_at)
     VALUES ('${sessionId}', 'workspace_ports', 'main', '${BASE_REVISION}', 'maia/${sessionId}', '[]', 'none', '${state}', ${kept.join(", ")}, '${now}', '${archivedAt}')`,
  );
};

describe("migration v080 (archived Sessions)", () => {
  it("leaves Sessions without a finished archive unarchived and backfills the proven ones", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 79, now);
    [
      "session_plain",
      "session_active",
      "session_archived",
      "session_removed",
    ].forEach((id) => {
      insertSession(database, id);
    });
    insertWorktree(database, "session_active", "active");
    insertWorktree(database, "session_archived", "archived");
    insertWorktree(database, "session_removed", "removed");
    (
      [
        ["session_archived", "ana"],
        ["session_active", "bo"],
      ] as const
    ).forEach(([id, owner]) => {
      database.exec(
        `UPDATE sessions SET labels_json = '{"owner":"${owner}"}' WHERE session_id = '${id}';
         INSERT INTO session_lineage(session_id, role, depth) VALUES ('${id}', 'orchestrator', 1);`,
      );
    });
    applyMigrations(database, 80, now);
    const rows = database
      .prepare(
        "SELECT session_id AS id, archived_at AS archivedAt FROM sessions ORDER BY session_id",
      )
      .all();
    expect(rows.map((row) => [row.id, row.archivedAt ?? "none"])).toEqual([
      ["session_active", "none"],
      ["session_archived", archivedAt],
      ["session_plain", "none"],
      ["session_removed", archivedAt],
    ]);
    const lineage = { depth: 1, role: "orchestrator" } as const;
    const slot = (owner: string) => () => {
      requireManagerSlot(database, {
        labels: { owner },
        lineage,
        projectId: "project_ports",
      });
    };
    expect(slot("ana")).not.toThrow();
    expect(slot("bo")).toThrow(
      expect.objectContaining({ code: "manager_exists" }),
    );
    database.close();
  });
});
