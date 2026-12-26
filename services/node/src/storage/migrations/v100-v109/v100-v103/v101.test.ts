import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-24T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

/** A Pi Session, which needs no executor binding, in a seeded Workspace. */
const insertSession = (database: DatabaseSync, sessionId: string): void => {
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
    )
    .run(sessionId, now, now);
};

const insertDelegation = (
  database: DatabaseSync,
  values: {
    readonly child?: string;
    readonly hostAuthority?: number;
    readonly parent?: string;
    readonly permission?: string;
  } = {},
): void => {
  database
    .prepare(
      `INSERT INTO session_delegations(
         child_session_id, parent_session_id, bound_host_authority, bound_permission_mode, created_at
       ) VALUES (?, ?, ?, NULLIF(?, ''), ?)`,
    )
    .run(
      values.child ?? "session_child",
      values.parent ?? "session_parent_elsewhere",
      values.hostAuthority ?? 1,
      values.permission ?? "",
      now,
    );
};

describe("migration 101", () => {
  it("adds the empty delegation table and leaves the earlier schema alone", () => {
    const before = migrated(100);
    const names = () =>
      before
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((table) => String(table.name));
    expect(names()).not.toContain("session_delegations");
    applyMigrations(before, 101, now);
    expect(names()).toContain("session_delegations");
    expect(
      before.prepare("SELECT count(*) AS n FROM session_delegations").get(),
    ).toEqual({ n: 0 });
  });

  it("links a child Session here to a parent this Node does not hold", () => {
    const database = migrated(101);
    insertSession(database, "session_child");
    insertDelegation(database, { permission: "default" });
    expect(
      database
        .prepare(
          `SELECT parent_session_id AS parentSessionId,
                  bound_host_authority AS boundHostAuthority,
                  bound_permission_mode AS boundPermission
             FROM session_delegations`,
        )
        .get(),
    ).toEqual({
      boundHostAuthority: 1,
      boundPermission: "default",
      parentSessionId: "session_parent_elsewhere",
    });
  });

  it("refuses a child Session this Node does not hold, and a second parent for one child", () => {
    const database = migrated(101);
    expect(() => {
      insertDelegation(database);
    }).toThrow(/FOREIGN KEY/u);
    insertSession(database, "session_child");
    insertDelegation(database);
    expect(() => {
      insertDelegation(database, { parent: "session_other" });
    }).toThrow(/UNIQUE|PRIMARY/u);
  });

  it("refuses a Session that is its own parent, an empty parent and a malformed grant", () => {
    const database = migrated(101);
    insertSession(database, "session_child");
    expect(() => {
      insertDelegation(database, { parent: "session_child" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertDelegation(database, { parent: "" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertDelegation(database, { hostAuthority: 2 });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertDelegation(database, { hostAuthority: 0, permission: "default" });
    }).toThrow(/CHECK/u);
  });

  it("never changes a delegation, and keeps a child that has one", () => {
    const database = migrated(101);
    insertSession(database, "session_child");
    insertDelegation(database);
    expect(() => {
      database.exec(
        "UPDATE session_delegations SET bound_host_authority = 0 WHERE child_session_id = 'session_child'",
      );
    }).toThrow(/immutable/u);
    expect(() => {
      database.exec("DELETE FROM sessions WHERE session_id = 'session_child'");
    }).toThrow(/FOREIGN KEY/u);
  });
});
