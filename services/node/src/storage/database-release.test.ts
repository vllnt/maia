import { join } from "node:path";
import { constants, DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Deferred, Effect, Fiber, FileSystem, type Scope } from "effect";
import { describe, expect, it } from "vitest";

import { releaseDatabase } from "./database-release.js";

const openDatabase = (path: string, readOnly = false) =>
  Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(path, { readOnly })),
    (database) =>
      Effect.sync(() => {
        // Also close the native handle when the regression assertion fails.
        if (database.isOpen) database.close();
      }),
  );

const acquireFixture = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({
    prefix: "maia-database-release-",
  });
  const path = join(root, "fixture.sqlite");
  const database = yield* openDatabase(path);
  yield* Effect.sync(() => {
    database.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=0;
      CREATE TABLE fixture_events(id INTEGER PRIMARY KEY);
      INSERT INTO fixture_events VALUES (1);`);
  });
  return { database, filesystem, path };
});

const runTest = <TError>(
  program: Effect.Effect<void, TError, FileSystem.FileSystem | Scope.Scope>,
) =>
  Effect.runPromise(
    program.pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

const releaseOutcome = (database: DatabaseSync, path: string) =>
  releaseDatabase(database, path).pipe(
    Effect.match({
      onFailure: (error) => error.code,
      onSuccess: () => "released",
    }),
  );

const rows = (database: DatabaseSync) =>
  database.prepare("SELECT id FROM fixture_events ORDER BY id").all();

describe("database release ownership", () => {
  it("closes normally and finalizes private file permissions", () =>
    runTest(
      Effect.gen(function* () {
        const { database, filesystem, path } = yield* acquireFixture;
        yield* filesystem.chmod(path, 0o644);
        expect(yield* releaseOutcome(database, path)).toBe("released");
        expect(database.isOpen).toBe(false);
        if (process.platform !== "win32")
          expect((yield* filesystem.stat(path)).mode & 0o777).toBe(0o600);
        const reopened = yield* openDatabase(path);
        yield* Effect.sync(() => {
          expect(rows(reopened)).toEqual([{ id: 1 }]);
        });
      }),
    ));

  it("preserves permission-finalization failures after the native handle closes", () =>
    runTest(
      Effect.gen(function* () {
        const { database, filesystem, path } = yield* acquireFixture;
        yield* filesystem.link(path, `${path}.alias`);
        expect(yield* releaseOutcome(database, path)).toBe("storage_corrupt");
        expect(database.isOpen).toBe(false);
      }),
    ));

  it("does not convert an already-closed handle into successful release", () =>
    runTest(
      Effect.gen(function* () {
        const { database, path } = yield* acquireFixture;
        yield* Effect.sync(() => {
          database.close();
        });
        expect(yield* releaseOutcome(database, path)).toBe(
          "resource_cleanup_failed",
        );
        expect(database.isOpen).toBe(false);
      }),
    ));

  it("closes only its own handle when an independent reader prevents truncation", () =>
    runTest(
      Effect.gen(function* () {
        const { database, path } = yield* acquireFixture;
        const reader = yield* openDatabase(path, true);
        yield* Effect.sync(() => {
          reader.exec("BEGIN");
          expect(rows(reader)).toEqual([{ id: 1 }]);
          database.exec("INSERT INTO fixture_events VALUES (2)");
          // SQLite reports busy in a result row rather than throwing here.
          expect(
            database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get(),
          ).toMatchObject({ busy: 1 });
        });
        expect(yield* releaseOutcome(database, path)).toBe("released");
        expect(database.isOpen).toBe(false);
        yield* Effect.sync(() => {
          expect(reader.isOpen).toBe(true);
          expect(rows(reader)).toEqual([{ id: 1 }]);
          reader.exec("ROLLBACK");
          expect(rows(reader)).toEqual([{ id: 1 }, { id: 2 }]);
        });
        const reopened = yield* openDatabase(path);
        yield* Effect.sync(() => {
          reopened.exec(
            "PRAGMA busy_timeout=0; INSERT INTO fixture_events VALUES (3)",
          );
          expect(rows(reopened)).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
        });
      }),
    ));

  it("finishes a failing scoped release when the owner fiber is interrupted", () =>
    runTest(
      Effect.gen(function* () {
        const { database, path } = yield* acquireFixture;
        const started = yield* Deferred.make<true>();
        const released = yield* Deferred.make<string>();
        const owner = yield* Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            releaseOutcome(database, path).pipe(
              Effect.flatMap((outcome) => Deferred.succeed(released, outcome)),
            ),
          );
          yield* Effect.sync(() => {
            database.exec(
              "BEGIN IMMEDIATE; INSERT INTO fixture_events VALUES (2)",
            );
          });
          yield* Deferred.succeed(started, true);
          yield* Effect.never;
        }).pipe(Effect.scoped, Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(owner);
        expect(yield* Deferred.await(released)).toBe("resource_cleanup_failed");
        expect(database.isOpen).toBe(false);
        const reopened = yield* openDatabase(path);
        yield* Effect.sync(() => {
          expect(rows(reopened)).toEqual([{ id: 1 }]);
        });
      }),
    ));

  it.each([
    "read transaction",
    "write transaction",
    "denied checkpoint",
  ] as const)(
    "closes the native handle after a checkpoint error from %s",
    (failure) =>
      runTest(
        Effect.gen(function* () {
          const { database, path } = yield* acquireFixture;
          yield* Effect.sync(() => {
            if (failure === "denied checkpoint") {
              database.setAuthorizer((action, name) =>
                action === constants.SQLITE_PRAGMA && name === "wal_checkpoint"
                  ? constants.SQLITE_DENY
                  : constants.SQLITE_OK,
              );
            } else {
              database.exec("BEGIN");
              expect(rows(database)).toEqual([{ id: 1 }]);
              if (failure === "write transaction")
                database.exec("INSERT INTO fixture_events VALUES (2)");
            }
          });
          expect(yield* releaseOutcome(database, path)).toBe(
            "resource_cleanup_failed",
          );
          expect(database.isOpen).toBe(false);
          const reopened = yield* openDatabase(path);
          yield* Effect.sync(() => {
            // Committed rows survive; closing rolls back the fixture's uncommitted write.
            expect(rows(reopened)).toEqual([{ id: 1 }]);
            reopened.exec(
              "PRAGMA busy_timeout=0; INSERT INTO fixture_events VALUES (3)",
            );
            expect(rows(reopened)).toEqual([{ id: 1 }, { id: 3 }]);
          });
        }),
      ),
  );
});
