import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";

import {
  makeMigratedTestDatabase,
  makeSessionTestDatabase,
} from "./database.js";

const at = "2026-08-10T08:00:00.000Z";

const migratedAfresh = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at);
  return database;
};

const schema = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name",
    )
    .all();

const settings = (database: DatabaseSync) =>
  [
    "application_id",
    "foreign_keys",
    "max_page_count",
    "trusted_schema",
    "user_version",
  ].map((name) => database.prepare(`PRAGMA ${name}`).get());

/** The columns the migrations fill with a random value, so no two databases share them. */
const identity = new Map([["event_journal_meta", ["epoch", "node_id"]]]);

const rows = (database: DatabaseSync, table: string) =>
  database
    .prepare(`SELECT * FROM "${table}"`)
    .all()
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).filter(
          ([column]) => identity.get(table)?.includes(column) !== true,
        ),
      ),
    );

const identityOf = (database: DatabaseSync) =>
  Object.values(
    database.prepare("SELECT epoch, node_id FROM event_journal_meta").get() ??
      {},
  );

const workspaces = (database: DatabaseSync) =>
  database.prepare("SELECT count(*) AS count FROM workspaces").get();

describe("test database", () => {
  it("is what running every migration leaves: schema, rows and connection settings", () => {
    const copy = makeMigratedTestDatabase(at);
    const afresh = migratedAfresh();
    expect(schema(copy)).toEqual(schema(afresh));
    expect(settings(copy)).toEqual(settings(afresh));
    const tables = schema(afresh).flatMap((row) =>
      row.type === "table" ? [String(row.name)] : [],
    );
    expect(tables.length).toBeGreaterThan(0);
    tables.forEach((table) => {
      expect(rows(copy, table), table).toEqual(rows(afresh, table));
    });
    copy.close();
    afresh.close();
  });

  it("has its own journal epoch and node ID, which stay guarded", () => {
    const first = makeMigratedTestDatabase(at);
    const second = makeMigratedTestDatabase(at);
    const afresh = migratedAfresh();
    const shape = [
      expect.stringMatching(/^[0-9a-f]{32}$/u),
      expect.stringMatching(/^node_[0-9a-f]{32}$/u),
    ];
    expect(identityOf(afresh)).toEqual(shape);
    expect(identityOf(first)).toEqual(shape);
    expect(identityOf(second)).toEqual(shape);
    expect(identityOf(first)[0]).not.toBe(identityOf(second)[0]);
    expect(identityOf(first)[1]).not.toBe(identityOf(second)[1]);
    expect(() =>
      first.prepare("UPDATE event_journal_meta SET node_id = 'node_x'").run(),
    ).toThrow(/never changes/u);
    first.close();
    second.close();
    afresh.close();
  });

  it("gives each caller its own database", () => {
    const first = makeSessionTestDatabase();
    const second = makeSessionTestDatabase();
    first.prepare("DELETE FROM workspaces").run();
    expect(workspaces(first)).toEqual({ count: 0 });
    expect(workspaces(second)).toEqual({ count: 1 });
    expect(workspaces(makeSessionTestDatabase())).toEqual({ count: 1 });
    first.close();
    second.close();
  });

  it("still refuses a row that breaks a foreign key", () => {
    const database = makeSessionTestDatabase();
    expect(() =>
      database
        .prepare(
          `INSERT INTO workspaces(
            workspace_id, project_id, name, kind, state, revision,
            created_at, updated_at
          ) VALUES ('workspace_02', 'project_missing', 'main', 'local-main', 'ready', 1, ?, ?)`,
        )
        .run(at, at),
    ).toThrow(/FOREIGN KEY/u);
    database.close();
  });
});
