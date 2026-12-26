import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-18T10:00:00.000Z";
const nil = JSON.parse("null") as null;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  // The executor check is under test, not the connection match.
  database.exec("DROP TRIGGER session_executor_bindings_match_connection");
  return database;
};

const insertBinding = (
  database: DatabaseSync,
  sessionId: string,
  executor: string,
) =>
  database
    .prepare(
      `INSERT INTO session_executor_bindings(session_id, executor,
         connection_id, created_at, model, effort)
       VALUES (?, ?, 'connection_1', ?, 'gpt-5', 'high')`,
    )
    .run(sessionId, executor, now);

const names = (database: DatabaseSync, type: string): readonly unknown[] =>
  database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = ? AND tbl_name IN ('session_executor_bindings', 'sessions', 'session_runtime_activations') AND sql LIKE '%session_executor_bindings%' ORDER BY name",
    )
    .all(type)
    .map((row) => row.name);

/** Schema 85 with foreign keys on, real parent rows and a Session bound for each vendor and for a gateway. */
const withBoundSessions = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 85, now);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  const connections: readonly (readonly [string, string])[] = [
    ["connection_codex", "codex-cli"],
    ["connection_claude", "claude-code"],
    ["connection_gateway", "codex-cli"],
  ];
  connections.forEach(([id, executor]) =>
    database
      .prepare(
        `INSERT INTO connections(connection_id, name, executor, config_root_kind,
           config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
         VALUES (?, ?, ?, 'maia-managed', ?, 'enabled', 2, 1, ?, ?)`,
      )
      .run(id, id.slice(11), executor, `/private/${id}`, now, now),
  );
  database
    .prepare(
      "INSERT INTO connection_gateways(connection_id, base_url, created_at) VALUES ('connection_gateway', 'https://gateway.example.com', ?)",
    )
    .run(now);
  const sessions: readonly (readonly [
    string,
    string,
    string,
    null | string,
    null | string,
  ])[] = [
    ["session_codex", "codex-cli", "connection_codex", nil, nil],
    ["session_claude", "claude-code", "connection_claude", nil, nil],
    [
      "session_gateway",
      "claude-code",
      "connection_gateway",
      "anthropic/claude-sonnet-4.5",
      "high",
    ],
  ];
  sessions.forEach(([sessionId, executor, connectionId, model, effort]) => {
    // The binding comes first: the Session's admission trigger reads it.
    database.exec("BEGIN");
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, executor,
           connection_id, model, effort, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(sessionId, executor, connectionId, model, effort, now);
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES (?, 'workspace_01', 1, 'codex', 'codex', 'idle', 1, ?, ?)`,
      )
      .run(sessionId, now, now);
    database.exec("COMMIT");
  });
  return database;
};

const bindings = (database: DatabaseSync) =>
  database
    .prepare("SELECT * FROM session_executor_bindings ORDER BY session_id")
    .all();

describe("migration 86: executor ids in a Session binding", () => {
  it("keeps a binding created before it, with its model and effort", () => {
    const database = openAt(85);
    insertBinding(database, "session_before", "codex-cli");
    applyMigrations(database, 86, now);
    expect(
      database
        .prepare(
          "SELECT executor, connection_id, model, effort FROM session_executor_bindings",
        )
        .all(),
    ).toEqual([
      {
        ["connection_id"]: "connection_1",
        effort: "high",
        executor: "codex-cli",
        model: "gpt-5",
      },
    ]);
  });

  it("admits a registered id and refuses any other shape", () => {
    const database = openAt(86);
    insertBinding(database, "session_echo", "test-echo");
    ["", "Echo", "1echo", "echo_1", "echo ", `a${"b".repeat(63)}`].forEach(
      (value, index) => {
        expect(() =>
          insertBinding(database, `session_bad_${String(index)}`, value),
        ).toThrow(/CHECK constraint failed/u);
      },
    );
  });

  it("keeps the binding's index, its guards and the two admission triggers", () => {
    const database = openAt(85);
    applyMigrations(database, 86, now);
    expect(names(database, "index")).toEqual([
      "session_executor_bindings_connection",
    ]);
    expect(names(database, "trigger")).toEqual([
      "session_executor_bindings_immutable_delete",
      "session_executor_bindings_immutable_update",
      "session_executor_bindings_match_connection",
      "session_runtime_activations_admitted_runtime_insert",
      "sessions_admitted_runtime_insert",
    ]);
  });

  it("keeps every binding of both vendors with foreign keys on, and its guards still raise", () => {
    const database = withBoundSessions();
    const before = bindings(database);
    expect(before).toHaveLength(3);
    applyMigrations(database, 86, now);
    expect(bindings(database)).toEqual(before);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    const bind = (executor: string, connectionId: string) =>
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, executor,
             connection_id, created_at) VALUES ('session_new', ?, ?, ?)`,
        )
        .run(executor, connectionId, now);
    expect(() => bind("claude-code", "connection_codex")).toThrow(
      /does not match/u,
    );
    expect(() => {
      database.exec("UPDATE session_executor_bindings SET effort = 'low'");
    }).toThrow(/immutable/u);
    expect(() => {
      database.exec("DELETE FROM session_executor_bindings");
    }).toThrow(/immutable/u);
    expect(() =>
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
             profile, state, revision, created_at, updated_at)
           VALUES ('session_unbound', 'workspace_01', 1, 'codex', 'codex', 'idle', 1, ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/require Pi identity or an executor binding/u);
  });
});
