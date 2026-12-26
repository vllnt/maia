import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestProject } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const seedSession = (database: DatabaseSync): void => {
  seedSessionTestProject(database, "project_approvals", { recordedAt: now });
  database
    .prepare(
      "INSERT INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at) VALUES ('workspace_01', 'project_approvals', 'main', 'local-main', 'ready', 1, ?, ?)",
    )
    .run(now, now);
  database
    .prepare(
      "INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at) VALUES ('session_01', 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)",
    )
    .run(now, now);
};

const insertApproval = (
  database: DatabaseSync,
  values: Readonly<Record<string, string>>,
) =>
  database
    .prepare(
      `INSERT INTO session_approvals(approval_id, session_id, turn_id, kind, status, record_json, created_at, expires_at)
       VALUES (?, ?, 'turn_01', ?, ?, '{}', ?, ?)`,
    )
    .run(
      values.approvalId ?? "approval_01",
      values.sessionId ?? "session_01",
      values.kind ?? "command",
      values.status ?? "pending",
      now,
      now,
    );

describe("migration 54: worker approvals", () => {
  it("adds the approvals of existing Sessions and refuses unknown kinds, states and Sessions", () => {
    const database = openAt(54);
    seedSession(database);
    insertApproval(database, {});
    expect(() =>
      insertApproval(database, { approvalId: "a2", kind: "shell" }),
    ).toThrow();
    expect(() =>
      insertApproval(database, { approvalId: "a3", status: "maybe" }),
    ).toThrow();
    expect(() =>
      insertApproval(database, { approvalId: "a4", sessionId: "missing" }),
    ).toThrow();
  });
});
