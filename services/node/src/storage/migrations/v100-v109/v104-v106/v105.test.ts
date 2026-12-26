import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const BEFORE = 104;
const CAPS = 105;

const now = "2026-11-25T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertSessions = (
  database: DatabaseSync,
  ...sessionIds: readonly string[]
): void => {
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  const insert = database.prepare(
    `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
       profile, state, revision, created_at, updated_at)
     VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
  );
  sessionIds.forEach((sessionId) => insert.run(sessionId, now, now));
};

const delegate = (
  database: DatabaseSync,
  child: string,
  parent: string,
): void => {
  database
    .prepare(
      `INSERT INTO session_delegations(
         child_session_id, parent_session_id, bound_host_authority, created_at
       ) VALUES (?, ?, 0, ?)`,
    )
    .run(child, parent, now);
};

const depths = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT child_session_id AS child, depth FROM session_delegations ORDER BY child_session_id",
    )
    .all()
    .map(({ child, depth }) => [child, depth]);

/**
 * A tree before the migration: a root orchestrator with a lineage worker,
 * a Pi spawn under that worker, a child delegated under the spawn, a child
 * delegated under that one, and a child whose parent lives on another Node.
 */
const seedTree = (database: DatabaseSync): void => {
  insertSessions(
    database,
    "session_root",
    "session_worker",
    "session_spawned",
    "session_delegated",
    "session_grandchild",
    "session_remote_child",
  );
  database.exec(
    `INSERT INTO session_lineage(session_id, role, depth) VALUES ('session_root', 'orchestrator', 1);
     INSERT INTO session_lineage(session_id, role, parent_session_id, depth)
       VALUES ('session_worker', 'worker', 'session_root', 2);
     INSERT INTO session_spawns(child_session_id, parent_session_id, harness, command_id, created_at)
       VALUES ('session_spawned', 'session_worker', 'pi', 'command_spawned', '${now}');`,
  );
  delegate(database, "session_delegated", "session_spawned");
  delegate(database, "session_grandchild", "session_delegated");
  delegate(database, "session_remote_child", "session_elsewhere");
};

describe("migration 105 (spawn caps)", () => {
  it("backfills each delegated child's depth from its chain on this Node", () => {
    const database = migrated(BEFORE);
    seedTree(database);
    applyMigrations(database, CAPS, now);
    expect(depths(database)).toEqual([
      ["session_delegated", 3],
      ["session_grandchild", 4],
      ["session_remote_child", 1],
    ]);
  });

  it("migrates a version 104 Node and keeps its bot principals", () => {
    const database = migrated(BEFORE);
    seedTree(database);
    database
      .prepare(
        `INSERT INTO node_principals(
           principal_id, kind, name, role, state, token_digest, created_at
         ) VALUES ('principal_1', 'bot', 'front-desk', 'reader', 'active', ?, ?)`,
      )
      .run(`sha256:${"a".repeat(64)}`, now);
    applyMigrations(database, CAPS, now);
    expect(
      database
        .prepare("SELECT user_version AS version FROM pragma_user_version")
        .get(),
    ).toEqual({ version: CAPS });
    expect(depths(database)).toEqual([
      ["session_delegated", 3],
      ["session_grandchild", 4],
      ["session_remote_child", 1],
    ]);
    expect(
      database
        .prepare("SELECT principal_id AS id, state FROM node_principals")
        .all(),
    ).toEqual([{ id: "principal_1", state: "active" }]);
  });

  it("keeps every delegation immutable after the backfill", () => {
    const database = migrated(BEFORE);
    seedTree(database);
    applyMigrations(database, CAPS, now);
    expect(() => {
      database.exec(
        "UPDATE session_delegations SET depth = 1 WHERE child_session_id = 'session_grandchild'",
      );
    }).toThrow(/immutable/u);
  });

  it("refuses a recorded depth outside 1 to 64", () => {
    const database = migrated(CAPS);
    insertSessions(database, "session_child");
    const insert = database.prepare(
      `INSERT INTO session_delegations(
         child_session_id, parent_session_id, bound_host_authority, created_at, depth
       ) VALUES ('session_child', 'session_elsewhere', 0, ?, ?)`,
    );
    expect(() => insert.run(now, 0)).toThrow(/CHECK/u);
    expect(() => insert.run(now, 65)).toThrow(/CHECK/u);
    insert.run(now, 64);
  });

  it("starts with no caps row and accepts only one in bounds", () => {
    const database = migrated(CAPS);
    expect(
      database.prepare("SELECT count(*) AS n FROM session_spawn_caps").get(),
    ).toEqual({ n: 0 });
    const insert = database.prepare(
      `INSERT INTO session_spawn_caps(stream, max_depth, max_fan_out, max_concurrency, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    expect(() => insert.run("other", 3, 8, 4, now)).toThrow(/CHECK/u);
    expect(() => insert.run("node", 9, 8, 4, now)).toThrow(/CHECK/u);
    expect(() => insert.run("node", 3, 65, 4, now)).toThrow(/CHECK/u);
    expect(() => insert.run("node", 3, 8, 0, now)).toThrow(/CHECK/u);
    insert.run("node", 3, 8, 4, now);
    expect(() => insert.run("node", 3, 8, 4, now)).toThrow(/UNIQUE|PRIMARY/u);
  });
});
