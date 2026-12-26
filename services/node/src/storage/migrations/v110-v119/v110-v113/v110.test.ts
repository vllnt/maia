import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 110;
const now = "2026-11-26T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

/** A parent Session and a delegated child, written the way the Node wrote them before this migration. */
const populated = (database: DatabaseSync): DatabaseSync => {
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES ('session_parent', 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?),
              ('session_local', 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
    )
    .run(now, now, now, now);
  database
    .prepare(
      `INSERT INTO session_delegations(child_session_id, parent_session_id,
         bound_host_authority, created_at, depth)
       VALUES ('session_local', 'session_parent', 0, ?, 1)`,
    )
    .run(now);
  return database;
};

/** The column a camelCase field names. */
const columnOf = (field: string) =>
  field.replaceAll(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);

const insert =
  (database: DatabaseSync, fields: Record<string, string>) => () => {
    const row = {
      childSessionId: "session_remote",
      linkedAt: now,
      node: "worker",
      parentSessionId: "session_parent",
      state: "linked",
      updatedAt: now,
      ...fields,
    };
    const names = Object.keys(row);
    database
      .prepare(
        `INSERT INTO session_remote_children(${names.map(columnOf).join(", ")})
         VALUES (${names.map(() => "?").join(", ")})`,
      )
      .run(...Object.values(row));
  };

describe(`migration ${String(VERSION)} (children on other Nodes)`, () => {
  it("upgrades a populated store with no child on another Node recorded, and keeps its delegations", () => {
    const database = populated(migrated(VERSION - 1));
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare("SELECT COUNT(*) AS n FROM session_remote_children")
        .get(),
    ).toEqual({ n: 0 });
    expect(
      database
        .prepare(
          "SELECT child_session_id AS child, parent_session_id AS parent FROM session_delegations",
        )
        .all(),
    ).toEqual([{ child: "session_local", parent: "session_parent" }]);
    expect(
      database
        .prepare("SELECT user_version AS version FROM pragma_user_version")
        .get(),
    ).toEqual({ version: VERSION });
  });

  it("holds a linked or orphaned child of a parent it holds, orphaned with its instant alone", () => {
    const database = populated(migrated(VERSION));
    expect(insert(database, {})).not.toThrow();
    expect(
      insert(database, {
        childSessionId: "session_orphan",
        orphanedAt: now,
        state: "orphaned",
      }),
    ).not.toThrow();
    expect(
      insert(database, { childSessionId: "session_a", state: "orphaned" }),
    ).toThrow(/CHECK/u);
    expect(
      insert(database, { childSessionId: "session_b", orphanedAt: now }),
    ).toThrow(/CHECK/u);
    expect(
      insert(database, { childSessionId: "session_c", state: "cancelled" }),
    ).toThrow(/CHECK/u);
    expect(
      insert(database, {
        childSessionId: "session_d",
        observedState: "gone",
      }),
    ).toThrow(/CHECK/u);
    expect(
      insert(database, { childSessionId: "session_e", node: "Worker" }),
    ).toThrow(/CHECK/u);
    expect(insert(database, { childSessionId: "session_parent" })).toThrow(
      /CHECK/u,
    );
    expect(
      insert(database, {
        childSessionId: "session_f",
        parentSessionId: "session_absent",
      }),
    ).toThrow(/FOREIGN KEY/u);
  });

  it("is refused by a build that knows only the schema before it", () => {
    const database = populated(migrated(VERSION));
    expect(() => {
      applyMigrations(database, VERSION - 1, now);
    }).toThrow();
  });
});
