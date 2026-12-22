import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-23T10:00:00.000Z";
const earlier = "2026-10-01T10:00:00.000Z";
const grantId = (digit: string) => `grant_${digit.repeat(32)}`;
const poolId = (digit: string) => `pool_${digit.repeat(32)}`;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertConnection = (
  database: DatabaseSync,
  name: string,
  createdAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind,
         config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES (?, ?, 'codex-cli', 'maia-managed', ?, 'enabled', 2, 1, ?, ?)`,
    )
    .run(
      `connection_${name}`,
      name,
      `/state/accounts/${name}`,
      createdAt,
      createdAt,
    );
};

const insertContainer = (
  database: DatabaseSync,
  suffix: string,
  createdAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO containers(container_id, name, revision, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?)`,
    )
    .run(`container_${suffix}`, suffix, createdAt, createdAt);
};

const insertGrant = (
  database: DatabaseSync,
  values: { id: string; revision: number; state: "active" | "revoked" },
): void => {
  database
    .prepare(
      `INSERT INTO connection_grants(grant_id, connection_id, scope_kind, scope_id,
         state, revision, created_at, updated_at)
       VALUES (?, 'connection_work', 'project', 'project_1', ?, ?, ?, ?)`,
    )
    .run(values.id, values.state, values.revision, now, now);
};

describe("migration 68: Connection grants and pools", () => {
  it("grants each existing account to the sole Workspace and seeds revisions", () => {
    const database = openAt(67);
    insertConnection(database, "work", earlier);
    insertConnection(database, "home", now);
    insertContainer(database, "one", earlier);
    applyMigrations(database, 68, now);
    const grants = database
      .prepare(
        `SELECT connection_id AS connectionId, scope_kind AS scopeKind,
           scope_id AS scopeId, state, revision, updated_at AS updatedAt
         FROM connection_grants ORDER BY sequence`,
      )
      .all();
    expect(grants).toEqual(
      [
        ["work", earlier],
        ["home", now],
      ].map(([name, updatedAt]) => ({
        connectionId: `connection_${String(name)}`,
        revision: 1,
        scopeId: "container_one",
        scopeKind: "workspace",
        state: "active",
        updatedAt,
      })),
    );
    const seeded = database
      .prepare(
        `SELECT count(*) AS n FROM aggregate_revisions
         WHERE aggregate_type = 'connection_grant' AND revision = 1`,
      )
      .get();
    expect(seeded?.n).toBe(2);
  });

  it("grants nothing on a Node with several Workspaces", () => {
    const database = openAt(67);
    insertConnection(database, "work", earlier);
    insertConnection(database, "home", now);
    insertContainer(database, "one", earlier);
    insertContainer(database, "two", now);
    applyMigrations(database, 68, now);
    const counts = database
      .prepare(
        `SELECT (SELECT count(*) FROM connection_grants) AS grants,
           (SELECT count(*) FROM aggregate_revisions
            WHERE aggregate_type = 'connection_grant') AS revisions`,
      )
      .get();
    expect(counts).toEqual({ grants: 0, revisions: 0 });
  });

  it("backfills nothing, and does not fail, on a Node with no Workspace or no account", () => {
    const empty = openAt(68);
    const accountsOnly = openAt(67);
    insertConnection(accountsOnly, "work", earlier);
    applyMigrations(accountsOnly, 68, now);
    [empty, accountsOnly].forEach((database) => {
      expect(
        database.prepare("SELECT count(*) AS n FROM connection_grants").get()
          ?.n,
      ).toBe(0);
    });
  });

  it("ties a grant's state to its revision and keeps its identity", () => {
    const database = openAt(68);
    insertConnection(database, "work", earlier);
    expect(() => {
      insertGrant(database, { id: grantId("a"), revision: 2, state: "active" });
    }).toThrow(/CHECK constraint failed/u);
    expect(() => {
      insertGrant(database, {
        id: grantId("a"),
        revision: 1,
        state: "revoked",
      });
    }).toThrow(/CHECK constraint failed/u);
    insertGrant(database, { id: grantId("a"), revision: 1, state: "active" });
    expect(() => {
      insertGrant(database, { id: grantId("b"), revision: 1, state: "active" });
    }).toThrow(/UNIQUE constraint failed/u);
    expect(() => {
      database.exec("UPDATE connection_grants SET scope_id = 'project_2'");
    }).toThrow(/keeps its identity/u);
    database.exec(
      "UPDATE connection_grants SET state = 'revoked', revision = 2",
    );
    expect(() => {
      database.exec("DELETE FROM connection_grants");
    }).toThrow(/never deleted/u);
  });

  it("keeps one pool per scope and never deletes it", () => {
    const database = openAt(68);
    const insertPool = (id: string, mode: string) => {
      database
        .prepare(
          `INSERT INTO connection_pools(pool_id, scope_kind, scope_id, mode,
             revision, created_at, updated_at)
           VALUES (?, 'project', 'project_1', ?, 1, ?, ?)`,
        )
        .run(id, mode, now, now);
    };
    expect(() => {
      insertPool(poolId("a"), "random");
    }).toThrow(/CHECK constraint failed/u);
    expect(() => {
      insertPool("pool_short", "rotate");
    }).toThrow(/CHECK constraint failed/u);
    insertPool(poolId("a"), "rotate");
    expect(() => {
      insertPool(poolId("b"), "single");
    }).toThrow(/UNIQUE constraint failed/u);
    expect(() => {
      database.exec("DELETE FROM connection_pools");
    }).toThrow(/never deleted/u);
  });
});
