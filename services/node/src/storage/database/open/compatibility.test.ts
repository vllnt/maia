import { chmod, link, lstat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, FileSystem } from "effect";
import { describe, expect, it } from "vitest";

import {
  databaseFileName,
  editedChecksum,
  futureMigration,
  holdHotWal,
  migratedTo,
  scopedConnection,
  snapshotTree,
  visitDatabase,
  writeDatabase,
  writeOrphanedWal,
} from "../../../testing/database-files.js";
import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
} from "../../schema/index.js";
import { nodeDatabaseInternals } from "../index.js";
import {
  acquire,
  makePaths,
  refusedUntouched,
  release,
  scopedPaths,
  storageTest,
} from "../testing/database-fixture.js";

describe("NodeDatabase", () => {
  it("fails closed when the schema-v11 migration checksum is altered", async () => {
    const paths = await makePaths();
    const initialized = await acquire(paths);
    await release(initialized);
    const database = new DatabaseSync(paths.databasePath);
    configureDatabase(database);
    database
      .prepare(
        "UPDATE schema_migrations SET checksum = 'altered' WHERE version = 11",
      )
      .run();
    database.close();
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_incompatible",
    });
  });

  it("fails closed when the schema-v12 migration checksum is altered", async () => {
    const paths = await makePaths();
    const initialized = await acquire(paths);
    await release(initialized);
    const database = new DatabaseSync(paths.databasePath);
    configureDatabase(database);
    database
      .prepare(
        "UPDATE schema_migrations SET checksum = 'altered' WHERE version = 12",
      )
      .run();
    database.close();
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_incompatible",
    });
  });

  it("fails closed when the readable schema tag does not match the numeric version", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    await release(resource);
    const database = new DatabaseSync(paths.databasePath);
    database.exec(
      "UPDATE storage_metadata SET value = 'maia.node-storage/v999' WHERE key = 'schema_tag'",
    );
    database.close();
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_corrupt",
    });
  });

  it("refuses an automatic downgrade without changing the newer schema", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    await release(resource);
    await expect(acquire(paths, 1)).rejects.toMatchObject({
      code: "storage_incompatible",
    });
    const database = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    expect(
      database
        .prepare("SELECT value FROM storage_metadata WHERE key = 'schema_tag'")
        .get(),
    ).toEqual({
      value: nodeDatabaseInternals.schemaTagForVersion(
        nodeDatabaseInternals.latestSchemaVersion,
      ),
    });
    database.close();
  });

  storageTest(
    "refuses newer data with storage_incompatible, naming both schemas, and touches nothing",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(
        paths.databasePath,
        migratedTo(nodeDatabaseInternals.latestSchemaVersion),
      );
      yield* visitDatabase(paths.databasePath);

      const refusal = yield* refusedUntouched(paths, 12);

      expect(refusal).toMatchObject({
        code: "storage_incompatible",
        retryable: false,
      });
      expect(refusal.message).toContain(
        `schema ${String(nodeDatabaseInternals.latestSchemaVersion)}`,
      );
      expect(refusal.message).toContain("schema 12");
    }),
  );

  storageTest(
    "refuses newer data kept in rollback-journal mode without converting it to a write-ahead log or changing its permissions",
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, (database) => {
        futureMigration(database);
        database.exec("PRAGMA journal_mode = DELETE");
      });
      yield* fileSystem.chmod(paths.databasePath, 0o644);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_incompatible" });
    }),
  );

  it("makes a compatible database private once the compatibility check passes", async () => {
    const paths = await makePaths();
    await release(await acquire(paths));
    await chmod(paths.databasePath, 0o644);

    const resource = await acquire(paths);
    const metadata = await lstat(paths.databasePath);
    await release(resource);

    if (process.platform !== "win32") {
      expect(metadata.mode & 0o777).toBe(0o600);
    }
  });

  storageTest(
    "refuses newer data that a hot write-ahead log carries and leaves the log alone",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, () => {
        return;
      });
      yield* holdHotWal(paths.databasePath, futureMigration);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_incompatible" });
    }),
  );

  storageTest(
    "refuses a diverged history with storage_incompatible and touches nothing",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, editedChecksum);
      yield* visitDatabase(paths.databasePath);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({
        code: "storage_incompatible",
        retryable: false,
      });
      expect(refusal.message).toContain(
        `schema ${String(nodeDatabaseInternals.latestSchemaVersion)}`,
      );
    }),
  );

  storageTest(
    "keeps a diverged history diverged when its schema tag also disagrees, and refuses before any backup",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, (database) => {
        migratedTo(12)(database);
        database.exec(
          "UPDATE schema_migrations SET checksum = 'edited' WHERE version = 12",
        );
        database.exec(
          "UPDATE storage_metadata SET value = 'maia.node-storage/v999' WHERE key = 'schema_tag'",
        );
      });
      yield* visitDatabase(paths.databasePath);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_incompatible" });
    }),
  );

  storageTest(
    "refuses a database it cannot read before the writable open, any backup or any migration",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, (database) => {
        migratedTo(12)(database);
        database.exec(
          "UPDATE storage_metadata SET value = 'maia.node-storage/v999' WHERE key = 'schema_tag'",
        );
      });
      yield* visitDatabase(paths.databasePath);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_corrupt" });
    }),
  );

  storageTest(
    "refuses an empty main file next to a write-ahead log instead of letting SQLite delete the log",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeOrphanedWal(paths.stateDirectory);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_corrupt" });
    }),
  );

  storageTest(
    "throws before any transaction begins when a migration targets newer data",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, futureMigration);
      const before = yield* snapshotTree(paths.stateDirectory);
      const database = yield* scopedConnection(paths.databasePath);

      const thrown = yield* Effect.try(() => {
        applyMigrations(database, 12, "2026-10-23T00:00:00.000Z");
      }).pipe(Effect.flip);

      expect(thrown.cause).toMatchObject({ code: "storage_incompatible" });
      expect(database.isTransaction).toBe(false);
      const after = yield* snapshotTree(paths.stateDirectory);
      expect(after[databaseFileName]?.sha256).toBe(
        before[databaseFileName]?.sha256,
      );
    }),
  );

  it("fails closed on altered migration history and hard-linked storage", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    await release(resource);
    const database = new DatabaseSync(paths.databasePath);
    database.exec(
      "UPDATE schema_migrations SET checksum = 'altered' WHERE version = 1",
    );
    database.close();
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_incompatible",
    });
    const hardLink = join(paths.stateDirectory, "hard-link.sqlite");
    await link(paths.databasePath, hardLink);
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_corrupt",
    });
  });
});
