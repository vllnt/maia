import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import { seedSessionTestWorkspace } from "../../../testing/database/index.js";

import { childOfSql, sessionParentSql } from "./parent-sql.js";

const now = "2026-11-25T10:00:00.000Z";

/** A parent with one child through each link: a lineage worker, a Pi spawn and a delegation from another Node. */
const tree = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, now);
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
  [
    "session_parent",
    "session_worker",
    "session_spawned",
    "session_delegated",
    "session_other",
  ].forEach((id) => insert.run(id, now, now));
  database.exec(
    `INSERT INTO session_lineage(session_id, role, depth) VALUES ('session_parent', 'orchestrator', 1);
     INSERT INTO session_lineage(session_id, role, parent_session_id, depth)
       VALUES ('session_worker', 'worker', 'session_parent', 2);
     INSERT INTO session_spawns(child_session_id, parent_session_id, harness, command_id, created_at)
       VALUES ('session_spawned', 'session_parent', 'pi', 'command_spawned', '${now}');
     INSERT INTO session_delegations(child_session_id, parent_session_id, bound_host_authority, created_at)
       VALUES ('session_delegated', 'session_parent', 0, '${now}');`,
  );
  return database;
};

describe("parent link SQL", () => {
  it("finds a parent's children through every link", () => {
    const rows = tree()
      .prepare(
        `SELECT session_id AS id FROM sessions WHERE ${childOfSql} ORDER BY session_id`,
      )
      .all("session_parent", "session_parent", "session_parent");
    expect(rows.map(({ id }) => id)).toEqual([
      "session_delegated",
      "session_spawned",
      "session_worker",
    ]);
  });

  it("reads each Session's one parent, and none for a top-level Session", () => {
    const rows = tree()
      .prepare(
        `SELECT session_id AS id, ${sessionParentSql} AS parent FROM sessions ORDER BY session_id`,
      )
      .all();
    expect(rows.map(({ id, parent }) => [id, parent ?? "none"])).toEqual([
      ["session_delegated", "session_parent"],
      ["session_other", "none"],
      ["session_parent", "none"],
      ["session_spawned", "session_parent"],
      ["session_worker", "session_parent"],
    ]);
  });
});
