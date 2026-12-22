import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const tableNames = (database: DatabaseSync): readonly string[] =>
  database
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND (name LIKE 'team\\_%' ESCAPE '\\'
         OR name = 'control_node_identities')
       ORDER BY name`,
    )
    .all()
    .map((row) => String(row.name));

const insertUser = (database: DatabaseSync, userId: string) =>
  database
    .prepare(
      `INSERT INTO team_users(user_id, display_name, state, revision,
         created_at, updated_at) VALUES (?, 'Ada', 'active', 1, ?, ?)`,
    )
    .run(userId, now, now);

describe("migration 60: team Workspace bootstrap", () => {
  it("adds the eight identity tables and leaves every earlier table", () => {
    const before = openAt(59);
    expect(tableNames(before)).toEqual([]);
    applyMigrations(before, 60, now);
    expect(tableNames(before)).toEqual([
      "control_node_identities",
      "team_client_active_contexts",
      "team_client_registrations",
      "team_devices",
      "team_users",
      "team_workspace_device_memberships",
      "team_workspace_user_memberships",
      "team_workspaces",
    ]);
  });

  it("admits only the bootstrap kinds, roles and states", () => {
    const database = openAt(60);
    insertUser(database, "user_1");
    const device = (kind: string) =>
      database
        .prepare(
          `INSERT INTO team_devices(device_id, user_id, authentication_kind,
             state, revision, created_at, updated_at)
           VALUES ('device_1', 'user_1', ?, 'active', 1, ?, ?)`,
        )
        .run(kind, now, now);
    expect(() => device("generated-key")).toThrow(/CHECK constraint failed/u);
    device("local-os-profile-owner");
    expect(() =>
      database
        .prepare(
          `INSERT INTO team_workspaces(team_workspace_id, kind, name, state,
             revision, created_at, updated_at)
           VALUES ('team_1', 'workspace', 'Team', 'active', 1, ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/CHECK constraint failed/u);
  });

  it("refuses a row without its parent and a second Node identity", () => {
    const database = openAt(60);
    expect(() =>
      database
        .prepare(
          `INSERT INTO team_devices(device_id, user_id, authentication_kind,
             state, revision, created_at, updated_at)
           VALUES ('device_1', 'user_missing', 'local-os-profile-owner',
             'active', 1, ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/FOREIGN KEY constraint failed/u);
    const identity = (slot: number, nodeId: string) =>
      database
        .prepare(
          `INSERT INTO control_node_identities(slot, node_id, node_epoch,
             revision, created_at, updated_at) VALUES (?, ?, 'epoch_1', 1, ?, ?)`,
        )
        .run(slot, nodeId, now, now);
    identity(1, "node_1");
    expect(() => identity(2, "node_2")).toThrow(/CHECK constraint failed/u);
    expect(() => identity(1, "node_3")).toThrow(/UNIQUE constraint failed/u);
  });

  it("never deletes an identity row", () => {
    const database = openAt(60);
    insertUser(database, "user_1");
    expect(() => {
      database.exec("DELETE FROM team_users");
    }).toThrow(/never deleted/u);
  });
});
