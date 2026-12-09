import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, Schema } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../journal/index.js";
import { readPragmaNumber, verifyIntegrity } from "../schema/index.js";

import { listLiveSessions, RESTORE_STREAM } from "./snapshot-restore.js";

/** Rows per table, keyed by table name; the snapshot manifest's `counts`. */
export type TableRowCounts = Readonly<Record<string, number>>;

/** A table name the manifest can carry and a count query can quote without escaping. */
const TABLE_NAME = /^[a-z][a-z0-9_]{0,127}$/u;

const decodeTableNames = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ name: Schema.String })),
);

/** Counts the rows of every ordinary and virtual table, in name order. */
export const countTableRows = (database: DatabaseSync): TableRowCounts =>
  Object.fromEntries(
    decodeTableNames(
      database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite~_%' ESCAPE '~' ORDER BY name",
        )
        .all(),
    )
      .map(({ name }) => name)
      .filter((name) => TABLE_NAME.test(name))
      .map((name) => [
        name,
        readPragmaNumber(database, `SELECT count(*) FROM "${name}"`),
      ]),
  );

/** What a snapshot reads of the Node's own connection. */
export type SnapshotDatabaseOperations = {
  readonly snapshot: {
    /**
     * Copies the open database into `path` through SQLite's online backup,
     * which stays consistent while the Node writes: it copies in steps and
     * starts again when another connection changes the source.
     */
    readonly backUpInto: (
      path: string,
    ) => Effect.Effect<void, NodeRuntimeError>;
    readonly countRows: Effect.Effect<TableRowCounts, NodeRuntimeError>;
    /** What a restore of this database reads of it. */
    readonly restore: {
      readonly databasePath: string;
      /** The receipt of a restore this database recorded, if any. */
      readonly findReceipt: (
        identity: Pick<
          PersistedCommand,
          "actorId" | "commandId" | "method" | "requestDigest"
        >,
      ) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
      readonly liveSessions: Effect.Effect<readonly string[], NodeRuntimeError>;
      /** Keys the restore previews' proofs; made once per open, never stored. */
      readonly proofKey: Uint8Array;
      /** The revision of the restore stream, 0 before the first restore. */
      readonly revision: Effect.Effect<string, NodeRuntimeError>;
    };
  };
};

const read = <TValue>(message: string, body: () => TValue) =>
  Effect.try({
    catch: (error) => asNodeRuntimeError(error, "storage_failed", message),
    try: body,
  });

const sqliteModule = Effect.tryPromise({
  catch: (error) =>
    asNodeRuntimeError(
      error,
      "storage_failed",
      "SQLite could not be loaded for the snapshot.",
    ),
  try: () => import("node:sqlite"),
});

/** What a restore reads of the running database; `proofKey` seals its previews. */
const restoreOperations = (database: DatabaseSync, databasePath: string) => ({
  databasePath,
  findReceipt: (identity: Parameters<typeof findPersistedCommand>[1]) =>
    read("The restore receipt could not be read.", () =>
      findPersistedCommand(database, identity),
    ),
  liveSessions: read("The live Sessions could not be read.", () =>
    listLiveSessions(database),
  ),
  proofKey: randomBytes(32),
  revision: read(
    "The restore revision could not be read.",
    () => getAggregateRevision(database, RESTORE_STREAM) ?? "0",
  ),
});

export const makeSnapshotDatabaseOperations = (
  database: DatabaseSync,
  databasePath: string,
): SnapshotDatabaseOperations => ({
  snapshot: {
    backUpInto: (path) =>
      Effect.flatMap(sqliteModule, (sqlite) =>
        Effect.tryPromise({
          catch: (error) =>
            asNodeRuntimeError(
              error,
              "storage_failed",
              "The Maia database could not be copied for the snapshot.",
            ),
          try: () => sqlite.backup(database, path),
        }),
      ),
    countRows: Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The Maia database rows could not be counted.",
        ),
      try: () => countTableRows(database),
    }),
    restore: restoreOperations(database, databasePath),
  },
});

/** The schema version and rows per table of a finished snapshot copy. */
export type SnapshotCopy = {
  readonly counts: TableRowCounts;
  readonly schemaVersion: number;
};

const openCopy = (
  database: typeof DatabaseSync,
  path: string,
): Effect.Effect<DatabaseSync, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The snapshot copy could not be opened.",
      ),
    try: () =>
      new database(path, {
        allowExtension: false,
        enableDoubleQuotedStringLiterals: false,
        readOnly: true,
      }),
  });

const readCopy = (
  copy: DatabaseSync,
): Effect.Effect<SnapshotCopy, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The snapshot copy failed its integrity check or could not be read.",
      ),
    try: () => {
      verifyIntegrity(copy);
      return {
        counts: countTableRows(copy),
        schemaVersion: readPragmaNumber(copy, "PRAGMA user_version"),
      };
    },
  });

/**
 * Runs the integrity check every migration backup passes on a finished
 * snapshot copy, then reads its schema version and rows per table. It
 * opens the copy without write access.
 */
export const finishSnapshotCopy = (
  path: string,
): Effect.Effect<SnapshotCopy, NodeRuntimeError> =>
  Effect.flatMap(sqliteModule, (sqlite) =>
    Effect.acquireUseRelease(
      openCopy(sqlite.DatabaseSync, path),
      readCopy,
      (copy) =>
        Effect.sync(() => {
          copy.close();
        }),
    ),
  );
