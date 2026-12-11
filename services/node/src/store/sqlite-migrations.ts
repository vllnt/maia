import { createHash } from "node:crypto";

import { Schema } from "effect";

import type { StoreConnection } from "../storage/transaction/index.js";

import { MigrationRefused } from "./store.js";

/** One step of the store's schema. A step adds tables, columns or indexes and removes nothing. */
export type StoreMigration = {
  readonly name: string;
  readonly sql: string;
  readonly version: number;
};

/** The store's schema on SQLite, in order. Append a step; never edit one. */
export const coordinationStoreMigrations: readonly StoreMigration[] = [
  {
    name: "coordination-store",
    sql: `
CREATE TABLE coordination_records (
  namespace TEXT NOT NULL CHECK (length(namespace) BETWEEN 1 AND 128),
  key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 256),
  revision INTEGER NOT NULL CHECK (revision > 0),
  value TEXT NOT NULL,
  PRIMARY KEY (namespace, key)
) STRICT, WITHOUT ROWID;

CREATE TABLE coordination_sequences (
  owner TEXT PRIMARY KEY NOT NULL CHECK (length(owner) BETWEEN 1 AND 256),
  value INTEGER NOT NULL CHECK (value > 0)
) STRICT, WITHOUT ROWID;

CREATE TABLE coordination_leases (
  name TEXT PRIMARY KEY NOT NULL CHECK (length(name) BETWEEN 1 AND 256),
  holder TEXT NOT NULL CHECK (length(holder) BETWEEN 1 AND 256),
  epoch INTEGER NOT NULL CHECK (epoch > 0),
  expires_at_ms INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
`,
    version: 1,
  },
];

const LEDGER_SQL = `CREATE TABLE IF NOT EXISTS coordination_store_migrations (
  version INTEGER PRIMARY KEY NOT NULL CHECK (version > 0),
  name TEXT NOT NULL UNIQUE,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT`;

const checksumOf = (sql: string): string =>
  createHash("sha256").update(sql).digest("hex");

const ledgerRowSchema = Schema.Struct({
  checksum: Schema.String,
  name: Schema.String,
  version: Schema.BigInt,
});
const decodeLedgerRows = Schema.decodeUnknownSync(
  Schema.Array(ledgerRowSchema),
);
const schemaRowSchema = Schema.Struct({
  name: Schema.String,
  sql: Schema.NullOr(Schema.String),
  type: Schema.String,
});
const decodeSchemaRows = Schema.decodeUnknownSync(
  Schema.Array(schemaRowSchema),
);
const columnRowSchema = Schema.Struct({
  name: Schema.String,
  notnull: Schema.BigInt,
  pk: Schema.BigInt,
  type: Schema.String,
});
const decodeColumnRows = Schema.decodeUnknownSync(
  Schema.Array(columnRowSchema),
);

/**
 * Every column of every table, and the definition of every other schema
 * object. Adding a column rewrites a table's own SQL, so the shape lists a
 * table column by column.
 */
const schemaShape = (database: StoreConnection): ReadonlySet<string> => {
  const rows = decodeSchemaRows(
    database
      .prepare(
        "SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite~_%' ESCAPE '~'",
      )
      .all(),
  );
  return new Set(
    rows.flatMap((row) =>
      row.type === "table"
        ? decodeColumnRows(
            database
              .prepare("SELECT * FROM pragma_table_xinfo(?)")
              .all(row.name),
          ).map(
            (column) =>
              `column ${row.name}.${column.name} ${column.type} ${String(column.notnull)} ${String(column.pk)}`,
          )
        : [`${row.type} ${row.name} ${row.sql ?? ""}`],
    ),
  );
};

const refuse = (version: number, reason: string): MigrationRefused =>
  new MigrationRefused({ message: reason, version });

const requireOrderedList = (migrations: readonly StoreMigration[]): void => {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1)
      throw refuse(migration.version, "Store migrations must count up from 1.");
  });
};

const requireKnownHistory = (
  database: StoreConnection,
  migrations: readonly StoreMigration[],
): number => {
  const applied = decodeLedgerRows(
    database
      .prepare(
        "SELECT version, name, checksum FROM coordination_store_migrations ORDER BY version",
      )
      .all(),
  );
  applied.forEach((row, index) => {
    const known = migrations[index];
    if (
      known === undefined ||
      row.version !== BigInt(known.version) ||
      row.name !== known.name ||
      row.checksum !== checksumOf(known.sql)
    )
      throw refuse(
        Number(row.version),
        "The store's migration history does not match this executable.",
      );
  });
  return applied.length;
};

const applyExpanding = (
  database: StoreConnection,
  migration: StoreMigration,
  appliedAt: string,
): void => {
  const before = schemaShape(database);
  database.exec(migration.sql);
  const after = schemaShape(database);
  const removed = [...before].find((entry) => !after.has(entry));
  if (removed !== undefined)
    throw refuse(
      migration.version,
      `A store migration may only add to the schema; it changed or removed: ${removed}`,
    );
  database
    .prepare(
      "INSERT INTO coordination_store_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    )
    .run(
      migration.version,
      migration.name,
      checksumOf(migration.sql),
      appliedAt,
    );
};

/**
 * Applies the pending store migrations in one write transaction. A history
 * this executable does not know (a newer store, an edited step) fails closed,
 * and a step that would remove or change any existing table column, index,
 * trigger or view rolls the whole batch back.
 */
export const applyStoreMigrations = (
  database: StoreConnection,
  migrations: readonly StoreMigration[],
  appliedAt: string,
): void => {
  requireOrderedList(migrations);
  database.inImmediateTransaction(() => {
    database.exec(LEDGER_SQL);
    const appliedCount = requireKnownHistory(database, migrations);
    migrations.slice(appliedCount).forEach((migration) => {
      applyExpanding(database, migration, appliedAt);
    });
  });
};
