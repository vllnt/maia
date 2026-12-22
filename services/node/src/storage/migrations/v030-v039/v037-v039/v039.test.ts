import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-29T10:00:00.000Z";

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
  applyMigrations(database, 39, at);
  database.exec(`
    INSERT INTO connections(connection_id, name, executor, config_root_kind,
        config_root_path, state, max_concurrent_sessions, revision,
        created_at, updated_at)
      VALUES ('connection_codex', 'work', 'codex-cli', 'system-default', NULL,
        'enabled', 1, 1, '${at}', '${at}');
  `);
  return database;
};

const bind = (database: DatabaseSync, executor: string) =>
  database
    .prepare(
      `INSERT INTO session_executor_bindings(session_id, executor,
         connection_id, created_at)
       VALUES ('session_01', ?, 'connection_codex', ?)`,
    )
    .run(executor, at);

describe("migration 39: vendor executor Session bindings", () => {
  it("binds a Session only to a connection of the same executor, once", () => {
    const database = open();
    expect(() => bind(database, "claude-code")).toThrow(
      /does not match its connection/u,
    );
    bind(database, "codex-cli");
    expect(() => {
      database.exec(
        "UPDATE session_executor_bindings SET created_at = created_at",
      );
    }).toThrow(/immutable/u);
    expect(() => {
      database.exec("DELETE FROM session_executor_bindings");
    }).toThrow(/immutable/u);
    database.close();
  });
});
