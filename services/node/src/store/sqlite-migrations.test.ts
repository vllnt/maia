import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { storeConnection } from "../storage/transaction/index.js";

import {
  applyStoreMigrations,
  coordinationStoreHistory,
  coordinationStoreMigrations,
  type StoreMigration,
} from "./sqlite-migrations.js";

const appliedAt = "2026-12-11T00:00:00.000Z";

const tables = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'coordination%' ORDER BY name",
    )
    .all();

const withExtra = (sql: string): readonly StoreMigration[] => [
  ...coordinationStoreMigrations,
  { name: "extra", sql, version: coordinationStoreMigrations.length + 1 },
];

describe("store migrations on SQLite", () => {
  it("creates the store's tables once and records each step", () => {
    using database = new DatabaseSync(":memory:");
    applyStoreMigrations(
      storeConnection(database),
      coordinationStoreMigrations,
      appliedAt,
    );
    applyStoreMigrations(
      storeConnection(database),
      coordinationStoreMigrations,
      appliedAt,
    );
    expect(tables(database)).toEqual([
      { name: "coordination_leases" },
      { name: "coordination_records" },
      { name: "coordination_sequences" },
      { name: "coordination_store_migrations" },
    ]);
    expect(
      database
        .prepare("SELECT version, name FROM coordination_store_migrations")
        .all(),
    ).toEqual([{ name: "coordination-store", version: 1 }]);
  });

  it("adds a column or a table in a later step", () => {
    using database = new DatabaseSync(":memory:");
    applyStoreMigrations(
      storeConnection(database),
      coordinationStoreMigrations,
      appliedAt,
    );
    applyStoreMigrations(
      storeConnection(database),
      withExtra(
        "ALTER TABLE coordination_leases ADD COLUMN note TEXT; CREATE INDEX coordination_leases_holder ON coordination_leases(holder);",
      ),
      appliedAt,
    );
    expect(
      database
        .prepare(
          "SELECT name FROM pragma_table_info('coordination_leases') WHERE name = 'note'",
        )
        .all(),
    ).toEqual([{ name: "note" }]);
  });

  it.each([
    ["drops a table", "DROP TABLE coordination_sequences"],
    ["drops a column", "ALTER TABLE coordination_leases DROP COLUMN holder"],
    [
      "renames a column",
      "ALTER TABLE coordination_records RENAME COLUMN value TO body",
    ],
    ["drops a table the Node owns", "DROP TABLE node_owned"],
  ])("refuses a step that %s and rolls the batch back", (_, sql) => {
    using database = new DatabaseSync(":memory:");
    database.exec("CREATE TABLE node_owned (id TEXT) STRICT");
    expect(() => {
      applyStoreMigrations(
        storeConnection(database),
        withExtra(sql),
        appliedAt,
      );
    }).toThrow(/may only add to the schema/u);
    expect(tables(database)).toEqual([]);
    expect(
      database
        .prepare("SELECT name FROM sqlite_schema WHERE name = 'node_owned'")
        .all(),
    ).toEqual([{ name: "node_owned" }]);
  });

  it("refuses a history this executable does not know", () => {
    using database = new DatabaseSync(":memory:");
    applyStoreMigrations(
      storeConnection(database),
      withExtra("CREATE TABLE coordination_newer (id TEXT) STRICT"),
      appliedAt,
    );
    expect(() => {
      applyStoreMigrations(
        storeConnection(database),
        coordinationStoreMigrations,
        appliedAt,
      );
    }).toThrow(/does not match this executable/u);
    const edited: readonly StoreMigration[] = [
      {
        ...coordinationStoreMigrations[0],
        name: "coordination-store",
        sql: "SELECT 1",
        version: 1,
      },
    ];
    expect(() => {
      applyStoreMigrations(storeConnection(database), edited, appliedAt);
    }).toThrow(/does not match this executable/u);
  });

  it("reports where the ledger stands without writing", () => {
    using database = new DatabaseSync(":memory:");
    const store = storeConnection(database);
    expect(coordinationStoreHistory(store)).toBe("migrates");
    expect(tables(database)).toEqual([]);
    applyStoreMigrations(store, coordinationStoreMigrations, appliedAt);
    expect(coordinationStoreHistory(store)).toBe("current");
    const later = withExtra("CREATE TABLE coordination_newer (id TEXT) STRICT");
    expect(coordinationStoreHistory(store, later)).toBe("migrates");
    applyStoreMigrations(store, later, appliedAt);
    expect(coordinationStoreHistory(store)).toBe("newer");
    database
      .prepare("DELETE FROM coordination_store_migrations WHERE version = 2")
      .run();
    database
      .prepare("UPDATE coordination_store_migrations SET checksum = 'edited'")
      .run();
    expect(coordinationStoreHistory(store)).toBe("diverged");
  });

  it("refuses a migration list that does not count up from 1", () => {
    using database = new DatabaseSync(":memory:");
    expect(() => {
      applyStoreMigrations(
        storeConnection(database),
        [{ name: "gap", sql: "SELECT 1", version: 2 }],
        appliedAt,
      );
    }).toThrow(/count up from 1/u);
  });
});
