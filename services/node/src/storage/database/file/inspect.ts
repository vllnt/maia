import type { DatabaseSync } from "node:sqlite";

import { Effect, FileSystem } from "effect";

import {
  LATEST_SCHEMA_VERSION,
  type StorageCompatibility,
  storageCompatibilityOf,
} from "../../schema/index.js";

const absent: StorageCompatibility = { verdict: "absent" };
const unreadable: StorageCompatibility = { verdict: "unreadable" };

const openReadOnly = (databasePath: string) =>
  Effect.tryPromise(() => import("node:sqlite")).pipe(
    Effect.flatMap((sqlite) =>
      Effect.try(
        () =>
          new sqlite.DatabaseSync(databasePath, {
            allowExtension: false,
            enableDoubleQuotedStringLiterals: false,
            readOnly: true,
          }),
      ),
    ),
  );

const closeQuietly = (database: { readonly close: () => void }) =>
  Effect.sync(() => {
    try {
      database.close();
    } catch {
      return;
    }
  });

/**
 * The verdict for the database at `databasePath`, read without changing the
 * database or its log: the connection cannot write, sets no journal mode,
 * applies no migration, takes no Node lock and creates no directory. A file
 * SQLite cannot open is `unreadable`; this effect never fails.
 *
 * The reads run in one SQLite read transaction under SQLite's normal locking,
 * so they see one consistent snapshot, including commits that still live in
 * a `-wal`, and a writer that starts or finishes meanwhile cannot make them
 * stale. The first read of a closed WAL database creates its `-shm` and an
 * empty `-wal`; SQLite keeps both. An empty main file beside a `-wal` is
 * `unreadable`, because SQLite would delete that log as an orphan.
 * `supportedVersion` is the newest schema the asking build reads and defaults
 * to this build's.
 */
export const inspectDatabaseFile = (
  databasePath: string,
  supportedVersion: number = LATEST_SCHEMA_VERSION,
): Effect.Effect<StorageCompatibility, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (!(yield* fileSystem.exists(databasePath))) return absent;
    if (
      (yield* fileSystem.exists(`${databasePath}-wal`)) &&
      Number((yield* fileSystem.stat(databasePath)).size) === 0
    ) {
      return unreadable;
    }
    return yield* Effect.acquireUseRelease(
      openReadOnly(databasePath),
      (database) =>
        Effect.try(() => {
          database.exec(
            "PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 1000; BEGIN",
          );
          const verdict = storageCompatibilityOf(database, supportedVersion);
          database.exec("COMMIT");
          return verdict;
        }),
      closeQuietly,
    );
  }).pipe(Effect.orElseSucceed(() => unreadable));

/**
 * Runs `read` on the database at `databasePath` over the same connection
 * `inspectDatabaseFile` opens: it cannot write, takes no Node lock and reads
 * one snapshot in one read transaction while the Node may write. Fails when
 * SQLite cannot open the file or `read` throws.
 */
export const readDatabaseFile = <TValue>(
  databasePath: string,
  read: (database: DatabaseSync) => TValue,
): Effect.Effect<TValue, unknown> =>
  Effect.acquireUseRelease(
    openReadOnly(databasePath),
    (database) =>
      Effect.try(() => {
        database.exec(
          "PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 1000; BEGIN",
        );
        const value = read(database);
        database.exec("COMMIT");
        return value;
      }),
    closeQuietly,
  );
