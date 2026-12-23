import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-02T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

type SessionRow = {
  readonly hostAuthority: number;
  readonly permissionMode?: string;
  readonly sessionId: string;
};

const insertSession = (database: DatabaseSync, row: SessionRow) =>
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
         runtime, profile, state, revision, created_at, updated_at,
         host_authority, permission_mode)
       VALUES (?, 'workspace_1', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?, ?, NULLIF(?, ''))`,
    )
    .run(row.sessionId, now, now, row.hostAuthority, row.permissionMode ?? "");

describe("migration 78: host-authority Sessions", () => {
  it("keeps a Session created before it sandboxed", () => {
    const database = openAt(74);
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
           runtime, profile, state, revision, created_at, updated_at)
         VALUES ('session_before', 'workspace_1', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
      )
      .run(now, now);
    applyMigrations(database, 78, now);
    expect(
      database
        .prepare(
          "SELECT host_authority AS hostAuthority, permission_mode IS NULL AS unset FROM sessions WHERE session_id = 'session_before'",
        )
        .get(),
    ).toEqual({ hostAuthority: 0, unset: 1 });
  });

  it("admits a host-authority Session with or without a permission mode", () => {
    const database = openAt(78);
    insertSession(database, {
      hostAuthority: 1,
      permissionMode: "bypassPermissions",
      sessionId: "session_1",
    });
    insertSession(database, { hostAuthority: 1, sessionId: "session_2" });
    insertSession(database, { hostAuthority: 0, sessionId: "session_3" });
    expect(
      database
        .prepare(
          "SELECT count(*) AS total FROM sessions WHERE host_authority = 1",
        )
        .get(),
    ).toEqual({ total: 2 });
  });

  it("refuses a flag outside 0 and 1, and a permission mode without host authority", () => {
    const database = openAt(78);
    expect(() =>
      insertSession(database, { hostAuthority: 2, sessionId: "session_4" }),
    ).toThrow(/CHECK constraint failed/u);
    expect(() =>
      insertSession(database, {
        hostAuthority: 0,
        permissionMode: "default",
        sessionId: "session_5",
      }),
    ).toThrow(/CHECK constraint failed/u);
    expect(() => {
      database.exec(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
           runtime, profile, state, revision, created_at, updated_at,
           host_authority, permission_mode)
         VALUES ('session_6', 'workspace_1', 1, 'pi', 'pi-rpc', 'idle', 1,
           '${now}', '${now}', 1, '')`,
      );
    }).toThrow(/CHECK constraint failed/u);
  });

  it("never changes the mode or the permission of a stored Session", () => {
    const database = openAt(78);
    insertSession(database, { hostAuthority: 0, sessionId: "session_box" });
    insertSession(database, {
      hostAuthority: 1,
      permissionMode: "plan",
      sessionId: "session_host",
    });
    const update = (column: string, value: number | string, id: string) =>
      database
        .prepare(`UPDATE sessions SET ${column} = ? WHERE session_id = ?`)
        .run(value, id);
    expect(() => update("host_authority", 1, "session_box")).toThrow(
      /session_host_authority_immutable/u,
    );
    expect(() => update("host_authority", 0, "session_host")).toThrow(
      /session_host_authority_immutable/u,
    );
    expect(() => update("permission_mode", "never", "session_host")).toThrow(
      /session_host_authority_immutable/u,
    );
    expect(() => update("state", "running", "session_host")).not.toThrow();
    expect(() => update("host_authority", 1, "session_host")).not.toThrow();
  });
});
