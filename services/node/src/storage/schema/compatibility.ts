import type { DatabaseSync } from "node:sqlite";

import { coordinationStoreHistory } from "../../store/index.js";
import { storeConnection } from "../transaction/index.js";

import {
  LATEST_SCHEMA_VERSION,
  migrationHistoryMatches,
  type MigrationRow,
  readMigrationRows,
  readPragmaNumber,
  readSchemaTag,
  schemaTagForVersion,
} from "./migrations.js";
import { sqlitePolicy } from "./policy.js";

/**
 * What a build can do with a database, decided from reads alone:
 * `absent` (no file), `readable` (this build's schema and migration history),
 * `migrates` (an older schema of this build's history: a migration is
 * required, which does not promise it succeeds), `newer` (a later schema, or
 * migrations this build does not know, the coordination store's included),
 * `diverged` (known migration versions with another name or checksum, or a
 * different history at the same schema number) and `unreadable` (SQLite fails to open it, another application
 * owns it, or its schema tag disagrees with its schema number). `readable`
 * covers the schema and the history, not the file: it runs no integrity check
 * and no file-ownership check, which the start of the Node performs.
 */
export type StorageVerdict =
  "absent" | "diverged" | "migrates" | "newer" | "readable" | "unreadable";

export type StorageCompatibility = {
  /** The database's schema number; missing when there is no database or SQLite fails to read it. */
  readonly schemaVersion?: number;
  readonly verdict: StorageVerdict;
};

const classifyHistory = (
  schemaVersion: number,
  rows: readonly MigrationRow[],
  supportedVersion: number,
): StorageCompatibility => {
  const newest = rows.reduce(
    (highest, row) => Math.max(highest, row.version),
    schemaVersion,
  );
  if (newest > supportedVersion) {
    return { schemaVersion: newest, verdict: "newer" };
  }
  if (!migrationHistoryMatches(rows, schemaVersion)) {
    return { schemaVersion, verdict: "diverged" };
  }
  return {
    schemaVersion,
    verdict: schemaVersion === supportedVersion ? "readable" : "migrates",
  };
};

const belongsToMaia = (database: DatabaseSync): boolean => {
  const applicationId = readPragmaNumber(database, "PRAGMA application_id");
  return applicationId === 0 || applicationId === sqlitePolicy.applicationId;
};

const hasTable = (database: DatabaseSync, name: string): boolean =>
  database
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

/** Schema 0 carries no tag; every later schema carries its own, as the opener expects. */
const schemaTagMatches = (
  database: DatabaseSync,
  schemaVersion: number,
): boolean =>
  (hasTable(database, "storage_metadata")
    ? readSchemaTag(database)
    : undefined) ===
  (schemaVersion === 0 ? undefined : schemaTagForVersion(schemaVersion));

const inspect = (
  database: DatabaseSync,
  supportedVersion: number,
): StorageCompatibility => {
  if (!belongsToMaia(database)) return { verdict: "unreadable" };
  const schemaVersion = readPragmaNumber(database, "PRAGMA user_version");
  if (schemaVersion > supportedVersion) {
    return { schemaVersion, verdict: "newer" };
  }
  const verdict = classifyHistory(
    schemaVersion,
    hasTable(database, "schema_migrations") ? readMigrationRows(database) : [],
    supportedVersion,
  );
  if (verdict.verdict !== "migrates" && verdict.verdict !== "readable")
    return verdict;
  if (!schemaTagMatches(database, schemaVersion))
    return { verdict: "unreadable" };
  const store = coordinationStoreHistory(storeConnection(database));
  return store === "newer" || store === "diverged"
    ? { schemaVersion, verdict: store }
    : verdict;
};

/**
 * The verdict for an open database, from reads alone: it sets no pragma and
 * applies no migration, so a connection that cannot write suffices. The
 * application identifier, schema number, schema tag and complete migration
 * history, name and checksum, take part. A schema number above
 * `supportedVersion` is `newer` at once, because a later build may lay out the
 * history differently. A disagreeing schema tag turns `readable` and `migrates`
 * into `unreadable` and leaves an established `newer` or `diverged` fault
 * standing. `supportedVersion` is the newest schema the asking build reads and
 * defaults to this build's. The `absent` verdict belongs to callers that find
 * no file.
 */
export const storageCompatibilityOf = (
  database: DatabaseSync,
  supportedVersion: number = LATEST_SCHEMA_VERSION,
): StorageCompatibility => {
  try {
    return inspect(database, supportedVersion);
  } catch {
    return { verdict: "unreadable" };
  }
};
