import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-29T10:00:00.000Z";
const later = "2026-11-29T11:00:00.000Z";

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
  applyMigrations(database, 47, at);
  return database;
};

const issue = (database: DatabaseSync, digit: string) =>
  database
    .prepare(
      `INSERT INTO session_credentials(credential_id, session_id, role,
         credential_digest, state, end_reason, issued_at, expires_at,
         revoked_at)
       VALUES (?, 'session_01', 'worker', ?, 'active', NULL, ?, ?, NULL)`,
    )
    .run(
      `credential_${digit.repeat(32)}`,
      `sha256:${digit.repeat(64)}`,
      at,
      later,
    );

describe("migration 47: Session credentials and guards", () => {
  it("keeps one active credential per Session and a revoked one revoked", () => {
    const database = open();
    issue(database, "1");
    expect(() => issue(database, "2")).toThrow(/UNIQUE/u);
    database.exec(`UPDATE session_credentials
      SET state = 'revoked', end_reason = 'replaced', revoked_at = '${at}'`);
    issue(database, "2");
    expect(() => {
      database.exec(`UPDATE session_credentials
        SET state = 'active', end_reason = NULL, revoked_at = NULL
        WHERE credential_id = 'credential_${"1".repeat(32)}'`);
    }).toThrow(/stays revoked/u);
    database.close();
  });
});
