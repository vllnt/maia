import { Effect } from "effect";

import { asNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import { coordinationStoreHistory } from "../../../store/index.js";
import {
  applyMigrations,
  LATEST_SCHEMA_VERSION,
  readPragmaString,
  readSchemaTag,
  rewriteIfScrubPending,
  schemaTagForVersion,
  verifyIntegrity,
} from "../../schema/index.js";
import { storeConnection } from "../../transaction/index.js";
import { createMigrationBackup, scrubMigrationBackups } from "../file/index.js";

import type { SqliteDatabase } from "./sqlite.js";

type MigrationBackupInput = {
  readonly currentVersion: number;
  readonly database: SqliteDatabase;
  readonly paths: ResolvedProfilePaths;
  /** The coordination store has migrations to apply at this start. */
  readonly storeMigrates: boolean;
  readonly targetVersion: number;
};

/** A Node opens and migrates the coordination store at the latest schema alone. */
export const storeMigrates = (
  database: SqliteDatabase,
  targetVersion: number,
) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_corrupt",
        "The coordination store's migration history could not be read.",
      ),
    try: () =>
      targetVersion === LATEST_SCHEMA_VERSION &&
      coordinationStoreHistory(storeConnection(database)) === "migrates",
  });

export const backUpIfRequired = (input: MigrationBackupInput) =>
  input.currentVersion > 0 &&
  (input.currentVersion < input.targetVersion || input.storeMigrates)
    ? Effect.tryPromise({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia database migration backup could not be created.",
          ),
        try: () =>
          createMigrationBackup(
            input.database,
            input.paths,
            input.currentVersion,
          ),
      })
    : Effect.void;

export const scrubBackupsIfPending = (
  database: SqliteDatabase,
  paths: ResolvedProfilePaths,
) =>
  scrubMigrationBackups(database, paths).pipe(
    Effect.mapError((error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The terminal output could not be scrubbed from the Maia migration backups. The next start retries.",
      ),
    ),
  );

export const migrateAndVerify = (
  database: SqliteDatabase,
  targetVersion: number,
  appliedAt: string,
) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_corrupt",
        "The Maia database migration could not be applied.",
      ),
    try: () => {
      applyMigrations(database, targetVersion, appliedAt);
      rewriteIfScrubPending(database);
      verifyIntegrity(database);
      if (readPragmaString(database, "PRAGMA journal_mode") !== "wal") {
        throw new TypeError(
          "The Maia database did not enter WAL journal mode.",
        );
      }
      if (readSchemaTag(database) !== schemaTagForVersion(targetVersion)) {
        throw new TypeError("The Maia database schema tag is invalid.");
      }
    },
  });
