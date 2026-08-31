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
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import type { ResolvedProfilePaths } from "../runtime/profile-paths.js";

import { verifyIntegrity } from "./migrations.js";
import { sqlitePolicy } from "./policy.js";

const MAX_BACKUP_COUNT = 8;
const MAX_BACKUP_DIRECTORY_ENTRIES = 64;
const backupNamePattern = /^migration-v\d+-[a-f0-9]{32}\.sqlite$/u;
const ignoreCleanupFailure = (): false => false;

type BackupEntry = {
  readonly modifiedAt: number;
  readonly path: string;
};

export const ensureOwnedRegularFile = async (path: string): Promise<void> => {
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
  if (process.platform !== "win32") await chmod(path, 0o600);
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
  await ensureOwnedRegularFile(path);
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

export const createMigrationBackup = async (
  database: DatabaseSync,
  paths: ResolvedProfilePaths,
  fromVersion: number,
): Promise<void> => {
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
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
