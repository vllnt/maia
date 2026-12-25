import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import {
  makeNodeRuntimeError,
  makeStorageIncompatibleError,
} from "../../runtime/errors/index.js";
import { migrationFourteenFreshSql } from "../migrations/v009-v019/index.js";

import { sqlitePolicy } from "./policy.js";
import { registeredMigrations } from "./registry/index.js";

type Migration = {
  readonly checksum: string;
  readonly name: string;
  /** Applies the SQL in place of a plain exec; a throw rolls the batch back. */
  readonly run?: (
    database: DatabaseSync,
    sql: string,
    appliedAt: string,
  ) => void;
  readonly sql: string;
  readonly version: number;
};

const migrations: readonly Migration[] = registeredMigrations;

export const LATEST_SCHEMA_VERSION = migrations.at(-1)?.version ?? 0;

export const schemaTagForVersion = (version: number): string =>
  `maia.node-storage/v${String(version)}`;

const migrationRowSchema = Schema.Struct({
  checksum: Schema.String,
  name: Schema.String,
  version: Schema.Number,
});
const decodeMigrationRow = Schema.decodeUnknownSync(migrationRowSchema);
const schemaTagRowSchema = Schema.Struct({ value: Schema.String });
const decodeSchemaTagRow = Schema.decodeUnknownSync(schemaTagRowSchema);
const numberRowSchema = Schema.Record(Schema.String, Schema.Number);
const decodeNumberRow = Schema.decodeUnknownSync(numberRowSchema);
const stringRowSchema = Schema.Record(Schema.String, Schema.String);
const decodeStringRow = Schema.decodeUnknownSync(stringRowSchema);

export const readPragmaNumber = (
  database: DatabaseSync,
  sql: string,
): number => {
  const value = Object.values(decodeNumberRow(database.prepare(sql).get()))[0];
  if (value === undefined || !Number.isSafeInteger(value)) {
    throw new TypeError("SQLite returned an invalid numeric pragma.");
  }
  return value;
};

export const readPragmaString = (
  database: DatabaseSync,
  sql: string,
): string => {
  const value = Object.values(decodeStringRow(database.prepare(sql).get()))[0];
  if (value === undefined) {
    throw new TypeError("SQLite returned an invalid string pragma.");
  }
  return value;
};

export const verifyIntegrity = (database: DatabaseSync): void => {
  if (
    readPragmaString(database, "PRAGMA quick_check(1)") !== "ok" ||
    database.prepare("PRAGMA foreign_key_check").get() !== undefined
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database failed its integrity check.",
    );
  }
};

const configureSecurityPragmas = (database: DatabaseSync): void => {
  database.enableLoadExtension(false);
  database.enableDefensive(true);
  database.exec(`
    PRAGMA busy_timeout = ${String(sqlitePolicy.busyTimeoutMs)};
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA journal_size_limit = ${String(sqlitePolicy.maximumWalBytes)};
    PRAGMA synchronous = FULL;
    PRAGMA temp_store = MEMORY;
    PRAGMA trusted_schema = OFF;
    PRAGMA wal_autocheckpoint = 1000;
  `);
};

const requireCompatibleApplicationId = (database: DatabaseSync): number => {
  const applicationId = readPragmaNumber(database, "PRAGMA application_id");
  if (applicationId !== 0 && applicationId !== sqlitePolicy.applicationId) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The database file belongs to a different application.",
    );
  }
  return applicationId;
};

const initializeApplicationId = (
  database: DatabaseSync,
  applicationId: number,
): void => {
  if (applicationId === sqlitePolicy.applicationId) return;
  database.exec(
    `PRAGMA application_id = ${String(sqlitePolicy.applicationId)}`,
  );
};

const verifyInitializedApplicationId = (database: DatabaseSync): void => {
  if (
    readPragmaNumber(database, "PRAGMA application_id") !==
    sqlitePolicy.applicationId
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database application identifier was not persisted.",
    );
  }
};

const enforcePageLimit = (database: DatabaseSync): void => {
  const pageSize = readPragmaNumber(database, "PRAGMA page_size");
  if (pageSize < 512 || pageSize > sqlitePolicy.maximumPageBytes) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database uses an unsupported page size.",
    );
  }
  const maximumPages = Math.floor(sqlitePolicy.maximumDatabaseBytes / pageSize);
  database.exec(`PRAGMA max_page_count = ${String(maximumPages)}`);
};

export const configureDatabase = (database: DatabaseSync): void => {
  configureSecurityPragmas(database);
  requireCompatibleApplicationId(database);
  enforcePageLimit(database);
};

export type MigrationRow = typeof migrationRowSchema.Type;

const migrationMatches = (
  row: MigrationRow,
  expected: Migration | undefined,
): boolean =>
  row.version === expected?.version &&
  row.name === expected?.name &&
  row.checksum === expected?.checksum;

export const readMigrationRows = (
  database: DatabaseSync,
): readonly MigrationRow[] =>
  database
    .prepare(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
    )
    .all()
    .map((row) => decodeMigrationRow(row));

/**
 * Whether `rows` match the migrations this executable applies up to
 * `version`: the same versions, names and checksums, with none missing or extra.
 */
export const migrationHistoryMatches = (
  rows: readonly MigrationRow[],
  version: number,
): boolean => {
  const expected = migrations.filter(
    (migration) => migration.version <= version,
  );
  return (
    rows.length === expected.length &&
    rows.every((row, index) => migrationMatches(row, expected[index]))
  );
};

const verifyAppliedMigrations = (
  database: DatabaseSync,
  targetVersion: number,
): void => {
  if (!migrationHistoryMatches(readMigrationRows(database), targetVersion)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database migration history does not match this executable.",
    );
  }
};

type MigrationWrite = {
  readonly afterMigration?: (version: number) => void;
  readonly appliedAt: string;
  readonly database: DatabaseSync;
  readonly freshFourteenEligible: boolean;
  readonly insert: ReturnType<DatabaseSync["prepare"]>;
  readonly writeSchemaTag: ReturnType<DatabaseSync["prepare"]>;
};

const migrationFourteenSourceTablesAreEmpty = (
  database: DatabaseSync,
): boolean =>
  [
    'SELECT 1 FROM "sessions" LIMIT 1',
    'SELECT 1 FROM "session_runtime_activations" LIMIT 1',
    'SELECT 1 FROM "session_turns" LIMIT 1',
    'SELECT 1 FROM "pi_rpc_authorization_permits" LIMIT 1',
  ].every((sql) => database.prepare(sql).get() === undefined);

const migrationSqlForWrite = (
  write: MigrationWrite,
  migration: Migration,
): string =>
  migration.version === 14 &&
  write.freshFourteenEligible &&
  write.database.isTransaction &&
  migrationFourteenSourceTablesAreEmpty(write.database)
    ? migrationFourteenFreshSql
    : migration.sql;

const applyOneMigration = (
  write: MigrationWrite,
  migration: Migration,
): void => {
  const sql = migrationSqlForWrite(write, migration);
  if (migration.run === undefined) write.database.exec(sql);
  else migration.run(write.database, sql, write.appliedAt);
  write.insert.run(
    migration.version,
    migration.name,
    migration.checksum,
    write.appliedAt,
  );
  write.writeSchemaTag.run(schemaTagForVersion(migration.version));
  write.database.exec(`PRAGMA user_version = ${String(migration.version)}`);
  write.afterMigration?.(migration.version);
};

const ensureMigrationInfrastructure = (database: DatabaseSync): void => {
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY NOT NULL,
    name TEXT UNIQUE NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS storage_metadata (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  ) STRICT, WITHOUT ROWID`);
};

export const readSchemaTag = (database: DatabaseSync): string | undefined => {
  const row = database
    .prepare("SELECT value FROM storage_metadata WHERE key = 'schema_tag'")
    .get();
  return row === undefined ? undefined : decodeSchemaTagRow(row).value;
};

const verifySchemaTag = (
  database: DatabaseSync,
  schemaVersion: number,
): void => {
  const actual = readSchemaTag(database);
  const expected =
    schemaVersion === 0 ? undefined : schemaTagForVersion(schemaVersion);
  if (actual !== expected) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database schema tag does not match its numeric version.",
    );
  }
};

const requireSupportedVersion = (
  database: DatabaseSync,
  targetVersion: number,
): number => {
  const current = readPragmaNumber(database, "PRAGMA user_version");
  if (current > targetVersion) {
    throw makeStorageIncompatibleError({
      databaseSchemaVersion: current,
      reason: "newer",
      supportedSchemaVersion: targetVersion,
    });
  }
  return current;
};

const makeMigrationWrite = (
  input: MigrationBatchInput,
  freshFourteenEligible: boolean,
): MigrationWrite => ({
  ...(input.afterMigration === undefined
    ? {}
    : { afterMigration: input.afterMigration }),
  appliedAt: input.appliedAt,
  database: input.database,
  freshFourteenEligible,
  insert: input.database.prepare(
    "INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
  ),
  writeSchemaTag: input.database.prepare(
    "INSERT INTO storage_metadata(key, value) VALUES ('schema_tag', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ),
});

const applyPendingMigrations = (
  write: MigrationWrite,
  currentVersion: number,
  targetVersion: number,
): void => {
  migrations
    .filter(
      ({ version }) => version > currentVersion && version <= targetVersion,
    )
    .forEach((migration) => {
      applyOneMigration(write, migration);
    });
};

const applyPendingMigrationState = (
  input: MigrationBatchInput,
  currentVersion: number,
  freshFourteenEligible: boolean,
): void => {
  ensureMigrationInfrastructure(input.database);
  verifyAppliedMigrations(input.database, currentVersion);
  verifySchemaTag(input.database, currentVersion);
  applyPendingMigrations(
    makeMigrationWrite(input, freshFourteenEligible),
    currentVersion,
    input.targetVersion,
  );
};

type MigrationBatchInput = {
  readonly afterMigration?: (version: number) => void;
  readonly appliedAt: string;
  readonly database: DatabaseSync;
  readonly targetVersion: number;
};

const isFreshV14Eligible = (input: {
  readonly applicationId: number;
  readonly currentVersion: number;
  readonly database: DatabaseSync;
}): boolean =>
  input.currentVersion === 0 &&
  input.applicationId === 0 &&
  !input.database.isTransaction &&
  input.database
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1",
    )
    .get() === undefined;

/** Whether a scrubbing migration's rewrite or backup scrub has yet to finish. */
export const isScrubPending = (database: DatabaseSync): boolean =>
  database
    .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'storage_scrub_pending'")
    .get() !== undefined;

/**
 * Rewrites the database while a migration's retry marker exists. The Node main open calls it; other callers apply migrations and never rewrite or contend, so no freed
 * page keeps the content it dropped once the next checkpoint moves the
 * rewritten pages into the main file. `VACUUM` cannot run inside the
 * migration transaction, so a crash or failure after the commit leaves the
 * marker, and the next start repeats the rewrite. A database created fresh
 * rewrites once, so every route reaches the same schema.
 */
export const rewriteIfScrubPending = (database: DatabaseSync): void => {
  if (isScrubPending(database)) database.exec("VACUUM");
};

/** Ends the retry marker once the rewrite and the backup scrub both finished. */
export const finishScrub = (database: DatabaseSync): void => {
  database.exec("DROP TABLE IF EXISTS storage_scrub_pending");
};

const verifyCurrentSchema = (
  database: DatabaseSync,
  targetVersion: number,
): void => {
  verifyAppliedMigrations(database, targetVersion);
  verifySchemaTag(database, targetVersion);
};

const verifyForeignKeysIfEnabled = (database: DatabaseSync): void => {
  if (
    readPragmaNumber(database, "PRAGMA foreign_keys") === 1 &&
    database.prepare("PRAGMA foreign_key_check").get() !== undefined
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database failed its foreign key check.",
    );
  }
};

const applyMigrationBatch = (input: MigrationBatchInput): void => {
  const { database, targetVersion } = input;
  const currentVersion = requireSupportedVersion(database, targetVersion);
  const applicationId = requireCompatibleApplicationId(database);
  const eligibility = { applicationId, currentVersion, database };
  const freshFourteenEligible = isFreshV14Eligible(eligibility);
  if (
    currentVersion === targetVersion &&
    applicationId === sqlitePolicy.applicationId
  ) {
    verifyCurrentSchema(database, targetVersion);
    return;
  }
  database.exec("BEGIN IMMEDIATE");
  try {
    initializeApplicationId(database, applicationId);
    if (currentVersion !== targetVersion) {
      applyPendingMigrationState(input, currentVersion, freshFourteenEligible);
    }
    verifyAppliedMigrations(database, targetVersion);
    verifySchemaTag(database, targetVersion);
    verifyInitializedApplicationId(database);
    verifyForeignKeysIfEnabled(database);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export const applyMigrations = (
  database: DatabaseSync,
  targetVersion: number,
  appliedAt: string,
): void => {
  applyMigrationBatch({ appliedAt, database, targetVersion });
};

export const migrationInternals = {
  applyMigrationBatch,
  migrations,
} as const;
