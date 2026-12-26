import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, FileSystem, Option } from "effect";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";

export const databaseFileName = "maia.sqlite";

const appliedAt = "2026-10-23T00:00:00.000Z";

/** A temporary directory that the surrounding scope removes. */
export const scopedDirectory = FileSystem.FileSystem.pipe(
  Effect.flatMap((fileSystem) =>
    fileSystem.makeTempDirectoryScoped({ prefix: "m-" }),
  ),
);

/** A connection the scope closes, registered before any step that can throw. */
export const scopedConnection = (
  path: string,
  options: ConstructorParameters<typeof DatabaseSync>[1] = {},
) =>
  Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(path, options)),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

const treeNames = (root: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) =>
      fileSystem.readDirectory(root, { recursive: true }),
    ),
    Effect.map((names) => [".", ...names]),
  );

const describeEntry = (root: string, name: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = join(root, name);
    const info = yield* fileSystem.stat(path);
    const changedAt = yield* Effect.sync(() => lstatSync(path).ctimeMs);
    const volatile = name.endsWith("-shm");
    const bytes =
      info.type === "File" && !volatile
        ? yield* fileSystem.readFile(path)
        : undefined;
    return [
      name,
      {
        mode: info.mode % 0o1_0000,
        ...(volatile
          ? {}
          : {
              changedAt,
              inode: Option.getOrUndefined(info.ino),
              modifiedAt: Option.getOrUndefined(info.mtime)?.getTime(),
            }),
        ...(bytes === undefined
          ? {}
          : { sha256: createHash("sha256").update(bytes).digest("hex") }),
      },
    ] as const;
  });

/**
 * Everything a reader could notice about the tree at `root`: each entry's
 * mode and modification time, and for the database files their inode and
 * digest. Shared memory (`-shm`) keeps its name and mode alone, because
 * readers legitimately touch it. A directory's modification time moves when
 * an entry appears or disappears, so a file created and removed meanwhile
 * shows too.
 */
export const snapshotTree = (root: string) =>
  treeNames(root).pipe(
    Effect.flatMap((names) =>
      Effect.forEach(names, (name) => describeEntry(root, name)),
    ),
    Effect.map((entries) => Object.fromEntries(entries)),
  );

const longAgo = new Date("2020-01-01T00:00:00.000Z");

/**
 * Dates each directory under `root` long ago, runs `run` and proves it left
 * the tree as it found it. A file created and removed meanwhile still moves
 * its directory's modification time.
 */
export const leavingUntouched = <TSuccess, TError, TServices>(
  root: string,
  run: Effect.Effect<TSuccess, TError, TServices>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(yield* treeNames(root), (name) => {
      const path = join(root, name);
      return Effect.flatMap(fileSystem.stat(path), (info) =>
        info.type === "Directory"
          ? fileSystem.utimes(path, longAgo, longAgo)
          : Effect.void,
      );
    });
    const before = yield* snapshotTree(root);
    const result = yield* run;
    expect(yield* snapshotTree(root)).toEqual(before);
    return result;
  });

/** Opens the database at `path` as a Maia build would, then lets `prepare` shape it. */
export const configuredConnection = (
  path: string,
  prepare: (database: DatabaseSync) => void,
) =>
  scopedConnection(path).pipe(
    Effect.tap((database) =>
      Effect.sync(() => {
        configureDatabase(database);
        prepare(database);
      }),
    ),
  );

/**
 * Creates the database file at `path` as `prepareDatabaseFile` does, private
 * to its owner, and closes it again.
 */
export const writeDatabase = (
  path: string,
  prepare: (database: DatabaseSync) => void,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (!(yield* fileSystem.exists(path))) {
      yield* fileSystem.writeFile(path, new Uint8Array(), { mode: 0o600 });
    }
    yield* Effect.scoped(configuredConnection(path, prepare));
  });

/** A database file in a scoped directory, shaped by `prepare` and closed again. */
export const makeDatabaseFile = (prepare: (database: DatabaseSync) => void) =>
  Effect.gen(function* () {
    const directory = yield* scopedDirectory;
    const path = join(directory, databaseFileName);
    yield* writeDatabase(path, prepare);
    return { directory, path };
  });

/** What a directory holds once a reader has visited its closed WAL database. */
export const withSidecars = [
  ".",
  databaseFileName,
  `${databaseFileName}-shm`,
  `${databaseFileName}-wal`,
];

/**
 * A first visit to the closed WAL database at `path` by a reader that cannot
 * write, so a later visit under test can prove it adds nothing beyond
 * `withSidecars`.
 */
export const visitDatabase = (path: string) =>
  Effect.scoped(
    Effect.map(scopedConnection(path, { readOnly: true }), (database) =>
      database.prepare("PRAGMA user_version").get(),
    ),
  ).pipe(Effect.asVoid);

export const migratedTo =
  (version: number) =>
  (database: DatabaseSync): void => {
    applyMigrations(database, version, appliedAt);
  };

/** A database written by a later build: one more migration and schema number. */
export const futureMigration = (database: DatabaseSync): void => {
  migratedTo(LATEST_SCHEMA_VERSION)(database);
  database
    .prepare(
      "INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, 'future_change', 'future', ?)",
    )
    .run(LATEST_SCHEMA_VERSION + 1, appliedAt);
  database.exec(`PRAGMA user_version = ${String(LATEST_SCHEMA_VERSION + 1)}`);
};

/** The latest schema number with a different history: one edited checksum. */
export const editedChecksum = (database: DatabaseSync): void => {
  migratedTo(LATEST_SCHEMA_VERSION)(database);
  database.exec(
    "UPDATE schema_migrations SET checksum = 'edited' WHERE version = 3",
  );
};

/**
 * Opens a writer that keeps its commits in the write-ahead log: the main file
 * keeps its older header while the log carries the newer state. The scope
 * closes the writer, also when `change` throws.
 */
export const holdHotWal = (
  path: string,
  change: (database: DatabaseSync) => void,
) =>
  configuredConnection(path, (writer) => {
    writer.exec("PRAGMA wal_autocheckpoint = 0");
    change(writer);
  });

/**
 * An empty main file in `directory` next to a write-ahead log that holds
 * committed frames: the pair SQLite treats as an orphan and deletes on open.
 * Returns the main file's path.
 */
export const writeOrphanedWal = (directory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const source = yield* makeDatabaseFile(migratedTo(12));
    yield* holdHotWal(source.path, migratedTo(LATEST_SCHEMA_VERSION));
    const path = join(directory, databaseFileName);
    yield* fileSystem.writeFile(path, new Uint8Array(), { mode: 0o600 });
    yield* fileSystem.copyFile(`${source.path}-wal`, `${path}-wal`);
    return path;
  });
