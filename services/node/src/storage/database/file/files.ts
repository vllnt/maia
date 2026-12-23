import { randomUUID } from "node:crypto";
import { constants as fileConstants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  opendir,
  rm,
} from "node:fs/promises";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import {
  finishScrub,
  isScrubPending,
  sqlitePolicy,
  verifyIntegrity,
} from "../../schema/index.js";

const MAX_BACKUP_COUNT = 8;
const MAX_BACKUP_DIRECTORY_ENTRIES = 64;
const backupNamePattern = /^migration-v\d+-[a-f0-9]{32}\.sqlite$/u;
const ignoreCleanupFailure = (): false => false;

type BackupEntry = {
  readonly modifiedAt: number;
  readonly path: string;
};

/**
 * Checks that `path` is a regular file this user owns, within the size limit,
 * and, unless `restrict` is false, tightens its mode to `0600`.
 */
export const ensureOwnedRegularFile = async (
  path: string,
  restrict = true,
): Promise<void> => {
  const metadata = await lstat(path);
  const owned =
    typeof process.getuid !== "function" || metadata.uid === process.getuid();
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.nlink !== 1 ||
    !owned
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database path is not a private regular file.",
    );
  }
  if (metadata.size > sqlitePolicy.maximumDatabaseBytes) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database exceeds its configured size limit.",
    );
  }
  if (restrict && process.platform !== "win32") await chmod(path, 0o600);
};

const ensureOwnedDirectory = async (path: string): Promise<void> => {
  const metadata = await lstat(path);
  const owned =
    typeof process.getuid !== "function" || metadata.uid === process.getuid();
  if (!metadata.isDirectory() || metadata.isSymbolicLink() || !owned) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database directory is not a private directory.",
    );
  }
  if (process.platform !== "win32") await chmod(path, 0o700);
};

/**
 * Creates the database file private to its owner, or checks that an existing
 * one is a regular file this user owns. An existing file keeps its
 * permissions; the caller tightens them with `ensureOwnedRegularFile` once it
 * accepts the data.
 */
export const prepareDatabaseFile = async (path: string): Promise<void> => {
  try {
    const handle = await open(path, "wx", 0o600);
    try {
      if (process.platform !== "win32") await handle.chmod(0o600);
    } finally {
      await handle.close();
    }
    return;
  } catch (error) {
    const alreadyExists =
      error instanceof Error && "code" in error && error.code === "EEXIST";
    if (!alreadyExists) throw error;
  }
  await ensureOwnedRegularFile(path, false);
};

const collectBackupEntries = async (
  directory: string,
): Promise<readonly BackupEntry[]> => {
  const handle = await opendir(directory);
  const entries: BackupEntry[] = [];
  const readNext = async (): Promise<void> => {
    const entry = await handle.read();
    if (entry === null) return;
    if (entries.length >= MAX_BACKUP_DIRECTORY_ENTRIES) {
      throw makeNodeRuntimeError(
        "storage_failed",
        "The Maia migration backup directory exceeds its entry limit.",
      );
    }
    if (entry.isFile() && backupNamePattern.test(entry.name)) {
      const path = join(directory, entry.name);
      const metadata = await lstat(path);
      entries.push({ modifiedAt: metadata.mtimeMs, path });
    }
    await readNext();
  };
  try {
    await readNext();
  } finally {
    await handle.close().catch(ignoreCleanupFailure);
  }
  return entries;
};

const pruneMigrationBackups = async (directory: string): Promise<void> => {
  const entries = await collectBackupEntries(directory);
  const obsolete = entries
    .toSorted((left, right) => right.modifiedAt - left.modifiedAt)
    .slice(MAX_BACKUP_COUNT);
  await Promise.all(
    obsolete.map(async (entry) => {
      await ensureOwnedRegularFile(entry.path);
      await rm(entry.path, { force: false, recursive: false });
    }),
  );
};

const verifyBackup = async (path: string): Promise<void> => {
  const sqlite = await import("node:sqlite");
  const backup = new sqlite.DatabaseSync(path, {
    allowExtension: false,
    enableDoubleQuotedStringLiterals: false,
    enableForeignKeyConstraints: true,
    readOnly: true,
  });
  try {
    verifyIntegrity(backup);
  } finally {
    backup.close();
  }
};

const removeBackupSidecar = async (path: string): Promise<void> => {
  try {
    await ensureOwnedRegularFile(path);
    await rm(path, { force: false, recursive: false });
  } catch (error) {
    const missing =
      error instanceof Error && "code" in error && error.code === "ENOENT";
    if (!missing) throw error;
  }
};

const removeBackupSidecars = async (backupPath: string): Promise<void> => {
  await Promise.all(
    ["-shm", "-wal"].map((suffix) =>
      removeBackupSidecar(`${backupPath}${suffix}`),
    ),
  );
};

const copyAndVerifyBackup = async (
  databasePath: string,
  backupPath: string,
): Promise<void> => {
  await copyFile(databasePath, backupPath, fileConstants.COPYFILE_EXCL);
  await ensureOwnedRegularFile(backupPath);
  try {
    await verifyBackup(backupPath);
  } finally {
    await removeBackupSidecars(backupPath);
  }
};

/**
 * Moves every commit from the write-ahead log into the main file, which is all
 * a backup copies. A reader that holds an older snapshot blocks the checkpoint
 * without raising an error: SQLite reports `busy` and the frames it left behind.
 * Rollback-journal mode reports `-1` for both counts and has no log to miss.
 */
const checkpointForBackup = (database: DatabaseSync): void => {
  const outcome = database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  if (outcome?.busy !== 0 || outcome.log !== outcome.checkpointed) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Maia database migration backup was refused because a reader still holds part of the write-ahead log. Retry once it finishes.",
      true,
    );
  }
};

export const createMigrationBackup = async (
  database: DatabaseSync,
  paths: ResolvedProfilePaths,
  fromVersion: number,
): Promise<void> => {
  checkpointForBackup(database);
  await ensureOwnedRegularFile(paths.databasePath);
  const directory = join(paths.stateDirectory, "migration-backups");
  await mkdir(directory, { mode: 0o700, recursive: true });
  await ensureOwnedDirectory(directory);
  const suffix = randomUUID().replaceAll("-", "");
  const backupPath = join(
    directory,
    `migration-v${String(fromVersion)}-${suffix}.sqlite`,
  );
  try {
    await copyAndVerifyBackup(paths.databasePath, backupPath);
    await pruneMigrationBackups(directory);
  } catch (error) {
    await rm(backupPath, { force: true, recursive: false }).catch(
      ignoreCleanupFailure,
    );
    throw error;
  }
};

const lift = <TValue>(attempt: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: (error) => error, try: attempt });

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/**
 * Deletes the stored terminal output from one open backup and rewrites its
 * file. The tables stay, so rolling back to the earlier version still works;
 * the delete cascades to the output events and the accounting triggers zero
 * the counters, as an eviction does. A backup without the table holds none.
 */
const scrubStoredOutput = (backup: DatabaseSync): void => {
  const stores =
    backup
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name = 'terminal_live_chunks'",
      )
      .get() !== undefined;
  if (!stores) return;
  backup.exec("PRAGMA secure_delete = ON");
  backup.exec("DELETE FROM terminal_live_chunks");
  backup.exec("VACUUM");
  checkpointForBackup(backup);
};

const scrubBackup = Effect.fn("scrubBackup")(function* (path: string) {
  yield* lift(() => ensureOwnedRegularFile(path));
  const sqlite = yield* lift(() => import("node:sqlite"));
  yield* Effect.acquireUseRelease(
    Effect.try({
      catch: (error) => error,
      try: () =>
        new sqlite.DatabaseSync(path, {
          allowExtension: false,
          enableDoubleQuotedStringLiterals: false,
          enableForeignKeyConstraints: true,
        }),
    }),
    (backup) =>
      Effect.try({
        catch: (error) => error,
        try: () => {
          scrubStoredOutput(backup);
        },
      }),
    (backup) =>
      Effect.sync(() => {
        backup.close();
      }),
  );
  yield* lift(() => verifyBackup(path));
  yield* lift(() => removeBackupSidecars(path));
});

/**
 * Finishes a pending terminal output scrub (D-175): removes the output from
 * every migration backup, then ends the retry marker. A failure leaves the
 * marker, so the next start repeats the main-file rewrite and this scrub. The
 * marker ends after a checkpoint moved the rewritten pages into the main file. The
 * scrub rewrites every backup that has the table, even an empty one, because
 * an earlier run may have deleted the rows and stopped before the rewrite.
 */
export const scrubMigrationBackups = Effect.fn("scrubMigrationBackups")(
  function* (database: DatabaseSync, paths: ResolvedProfilePaths) {
    if (!isScrubPending(database)) return;
    const entries = yield* lift(() =>
      collectBackupEntries(join(paths.stateDirectory, "migration-backups")),
    ).pipe(
      Effect.catchIf(isMissing, () =>
        Effect.succeed<readonly BackupEntry[]>([]),
      ),
    );
    yield* Effect.forEach(
      entries,
      ({ path }) =>
        scrubBackup(path).pipe(
          Effect.mapError(() =>
            makeNodeRuntimeError(
              "storage_failed",
              `The terminal output could not be scrubbed from the backup ${basename(path)}. Move it out of state/migration-backups/ to start the Node.`,
            ),
          ),
        ),
      { discard: true },
    );
    checkpointForBackup(database);
    finishScrub(database);
  },
);
