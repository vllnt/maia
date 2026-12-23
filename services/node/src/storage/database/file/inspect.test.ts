import { join } from "node:path";
import type * as NodeSqlite from "node:sqlite";
import { pathToFileURL } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, FileSystem, Scope } from "effect";
import { expect, vi } from "vitest";

import {
  databaseFileName,
  editedChecksum,
  futureMigration,
  holdHotWal,
  leavingUntouched,
  makeDatabaseFile,
  migratedTo,
  scopedConnection,
  scopedDirectory,
  snapshotTree,
  visitDatabase,
  withSidecars,
  writeOrphanedWal,
} from "../../../testing/database-files.js";
import {
  LATEST_SCHEMA_VERSION,
  readPragmaNumber,
  type StorageCompatibility,
} from "../../schema/index.js";

import { inspectDatabaseFile } from "./inspect.js";

const connections = vi.hoisted(
  (): {
    readonly afterPrepare: (() => void)[];
    readonly options: unknown[];
  } => ({ afterPrepare: [], options: [] }),
);

vi.mock("node:sqlite", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeSqlite>();
  const recording = new Proxy(actual.DatabaseSync, {
    construct: (target, arguments_) => {
      connections.options.push(arguments_[1]);
      const database: NodeSqlite.DatabaseSync = Reflect.construct(
        target,
        arguments_,
      );
      return new Proxy(database, {
        get: (instance, key) => {
          const member: unknown = Reflect.get(instance, key, instance);
          if (typeof member !== "function") return member;
          return (...callArguments: unknown[]): unknown => {
            const result: unknown = Reflect.apply(
              member,
              instance,
              callArguments,
            );
            if (key === "prepare") connections.afterPrepare.shift()?.();
            return result;
          };
        },
      });
    },
  });
  return Object.fromEntries([
    ...Object.entries(actual),
    ["DatabaseSync", recording],
  ]);
});

const olderSchema = 12;

const listing = (directory: string) =>
  snapshotTree(directory).pipe(
    Effect.map((snapshot) => Object.keys(snapshot).toSorted()),
  );

/** The real file system, except that `race` runs right after a check looks for a `-wal` file and finds none. */
const writerAppearsAfterMissingWal = (race: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const real = yield* FileSystem.FileSystem;
    return FileSystem.makeNoop({
      ...real,
      exists: (path) =>
        real
          .exists(path)
          .pipe(
            Effect.tap((found) =>
              !found && path.endsWith("-wal") ? race : Effect.void,
            ),
          ),
    });
  });

/**
 * Runs `commit` right after the next connection prepares its second
 * statement: the first has read the database, so a reader inside a
 * transaction holds its snapshot, and the second has not read yet.
 */
const commitBetweenFirstReads = (commit: Effect.Effect<void>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      connections.afterPrepare.push(
        () => {
          return;
        },
        () => {
          Effect.runSync(commit);
        },
      );
    }),
    () =>
      Effect.sync(() => {
        connections.afterPrepare.splice(0);
      }),
  );

const cases: readonly (readonly [
  string,
  (database: NodeSqlite.DatabaseSync) => void,
  StorageCompatibility,
])[] = [
  [
    "readable",
    migratedTo(LATEST_SCHEMA_VERSION),
    { schemaVersion: LATEST_SCHEMA_VERSION, verdict: "readable" },
  ],
  [
    "migrates",
    migratedTo(olderSchema),
    { schemaVersion: olderSchema, verdict: "migrates" },
  ],
  [
    "newer",
    futureMigration,
    { schemaVersion: LATEST_SCHEMA_VERSION + 1, verdict: "newer" },
  ],
  [
    "diverged",
    editedChecksum,
    { schemaVersion: LATEST_SCHEMA_VERSION, verdict: "diverged" },
  ],
];

layer(NodeFileSystem.layer)("inspectDatabaseFile", (it) => {
  cases.forEach(([verdict, prepare, expected]) => {
    it.effect(
      `reports ${verdict} and leaves every database file as it found it`,
      () =>
        Effect.gen(function* () {
          const { directory, path } = yield* makeDatabaseFile(prepare);
          yield* visitDatabase(path);

          const found = yield* leavingUntouched(
            directory,
            inspectDatabaseFile(path),
          );

          expect(found).toEqual(expected);
          expect(yield* listing(directory)).toEqual(withSidecars);
        }),
    );
  });

  it.effect(
    "adds only a shared-memory file and an empty log on its first visit to a quiet database",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { directory, path } = yield* makeDatabaseFile(
          migratedTo(LATEST_SCHEMA_VERSION),
        );
        const before = yield* snapshotTree(directory);

        const first = yield* inspectDatabaseFile(path);
        const after = yield* snapshotTree(directory);
        const log = yield* fileSystem.stat(`${path}-wal`);
        const second = yield* leavingUntouched(
          directory,
          inspectDatabaseFile(path),
        );

        expect(first).toEqual({
          schemaVersion: LATEST_SCHEMA_VERSION,
          verdict: "readable",
        });
        expect(second).toEqual(first);
        expect(Object.keys(after).toSorted()).toEqual(withSidecars);
        expect(after[databaseFileName]).toEqual(before[databaseFileName]);
        expect(Number(log.size)).toBe(0);
      }),
  );

  it.effect("opens every connection read-only", () =>
    Effect.gen(function* () {
      const hot = yield* makeDatabaseFile(migratedTo(olderSchema));
      yield* holdHotWal(hot.path, migratedTo(LATEST_SCHEMA_VERSION));
      const quiet = yield* makeDatabaseFile(migratedTo(olderSchema));
      connections.options.splice(0);

      yield* inspectDatabaseFile(quiet.path);
      yield* inspectDatabaseFile(hot.path);

      expect(connections.options).toEqual([
        expect.objectContaining({ readOnly: true }),
        expect.objectContaining({ readOnly: true }),
      ]);
    }),
  );

  it.effect(
    "reports a file that is not a database as unreadable without changing it",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const directory = yield* scopedDirectory;
        const path = join(directory, databaseFileName);
        yield* fileSystem.writeFileString(
          path,
          "this is not a SQLite database, ".repeat(64),
        );

        const found = yield* leavingUntouched(
          directory,
          inspectDatabaseFile(path),
        );

        expect(found).toEqual({ verdict: "unreadable" });
      }),
  );

  it.effect("reports a missing database without creating its directory", () =>
    Effect.gen(function* () {
      const root = yield* scopedDirectory;

      const found = yield* leavingUntouched(
        root,
        inspectDatabaseFile(join(root, "state", "profile", databaseFileName)),
      );

      expect(found).toEqual({ verdict: "absent" });
      expect(yield* listing(root)).toEqual(["."]);
    }),
  );

  it.effect(
    "judges the database against the schema the asking build supports",
    () =>
      Effect.gen(function* () {
        const { path } = yield* makeDatabaseFile(migratedTo(olderSchema));

        expect(yield* inspectDatabaseFile(path, olderSchema)).toEqual({
          schemaVersion: olderSchema,
          verdict: "readable",
        });
        expect(yield* inspectDatabaseFile(path, olderSchema - 1)).toEqual({
          schemaVersion: olderSchema,
          verdict: "newer",
        });
      }),
  );

  it.effect(
    "reads committed state that still lives in a hot write-ahead log",
    () =>
      Effect.gen(function* () {
        const { directory, path } = yield* makeDatabaseFile(
          migratedTo(olderSchema),
        );
        yield* holdHotWal(path, migratedTo(LATEST_SCHEMA_VERSION));
        const mainFileVersion = yield* Effect.scoped(
          Effect.map(
            scopedConnection(
              `${pathToFileURL(path).href}?mode=ro&immutable=1`,
              {
                readOnly: true,
              },
            ),
            (database) => readPragmaNumber(database, "PRAGMA user_version"),
          ),
        );

        const found = yield* leavingUntouched(
          directory,
          inspectDatabaseFile(path),
        );

        expect(mainFileVersion).toBe(olderSchema);
        expect(found).toEqual({
          schemaVersion: LATEST_SCHEMA_VERSION,
          verdict: "readable",
        });
        expect(yield* listing(directory)).toEqual(withSidecars);
      }),
  );

  it.effect("reports a newer schema that a hot write-ahead log carries", () =>
    Effect.gen(function* () {
      const { directory, path } = yield* makeDatabaseFile(
        migratedTo(LATEST_SCHEMA_VERSION),
      );
      yield* holdHotWal(path, (database) => {
        database.exec(
          `PRAGMA user_version = ${String(LATEST_SCHEMA_VERSION + 1)}`,
        );
      });

      const found = yield* leavingUntouched(
        directory,
        inspectDatabaseFile(path),
      );

      expect(found).toEqual({
        schemaVersion: LATEST_SCHEMA_VERSION + 1,
        verdict: "newer",
      });
    }),
  );

  it.effect(
    "does not open an empty main file next to a write-ahead log, which SQLite would delete",
    () =>
      Effect.gen(function* () {
        const directory = yield* scopedDirectory;
        const path = yield* writeOrphanedWal(directory);

        const found = yield* leavingUntouched(
          directory,
          inspectDatabaseFile(path),
        );

        expect(found).toEqual({ verdict: "unreadable" });
        expect(yield* listing(directory)).toEqual([
          ".",
          databaseFileName,
          `${databaseFileName}-wal`,
        ]);
      }),
  );

  it.effect(
    "race: reads the newer schema when a writer creates the log right after the check looked for it",
    () =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const { directory, path } = yield* makeDatabaseFile(
          migratedTo(LATEST_SCHEMA_VERSION),
        );
        const writerStarts = holdHotWal(path, futureMigration).pipe(
          Effect.asVoid,
          Effect.provideService(Scope.Scope, scope),
        );
        const racing = yield* writerAppearsAfterMissingWal(writerStarts);

        const found = yield* inspectDatabaseFile(path).pipe(
          Effect.provideService(FileSystem.FileSystem, racing),
        );

        expect(found).toEqual({
          schemaVersion: LATEST_SCHEMA_VERSION + 1,
          verdict: "newer",
        });
        expect(yield* listing(directory)).toContain(`${databaseFileName}-wal`);
      }),
  );

  it.effect(
    "race: judges one snapshot when a writer commits a newer schema between the check's reads",
    () =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const { path } = yield* makeDatabaseFile(
          migratedTo(LATEST_SCHEMA_VERSION),
        );
        yield* commitBetweenFirstReads(
          holdHotWal(path, futureMigration).pipe(
            Effect.asVoid,
            Effect.provideService(Scope.Scope, scope),
          ),
        );

        const found = yield* inspectDatabaseFile(path);

        expect(found).toEqual({
          schemaVersion: LATEST_SCHEMA_VERSION,
          verdict: "readable",
        });
      }),
  );
});
