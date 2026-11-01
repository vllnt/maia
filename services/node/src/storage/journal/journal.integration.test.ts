import { join } from "node:path";
import { constants, DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Schema,
  type Scope,
} from "effect";
import { describe, expect, it } from "vitest";

import {
  listObservationRecords,
  readEventJournalSnapshot,
} from "../../events/index.js";
import { isPrivateJournalRead } from "../../testing/journal-private-reads.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../schema/index.js";

import { commitCommand } from "./journal.js";
import { wrapStoreRead } from "./store-effect.js";

const recordedAt = "2026-09-04T00:00:00.000Z";

const openDatabase = (path: string, readOnly = false) =>
  Effect.acquireRelease(
    wrapStoreRead(() => new DatabaseSync(path, { readOnly })),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

const append = (
  database: DatabaseSync,
  sequence: number,
  eventPayloadJson = '{"private":"wal_private_payload"}',
) =>
  commitCommand(
    database,
    {
      actorId: "actor_local",
      aggregateId: "session_one",
      aggregateType: "session",
      commandId: `command_wal_${String(sequence)}`,
      eventPayloadJson,
      eventType: "session.renamed",
      expectedRevision: BigInt(sequence - 1),
      method: "session.update",
      requestDigest: "0".repeat(64),
      resultJson: "{}",
      targetId: "session_one",
      targetType: "session",
    },
    recordedAt,
  );

const denyPrivateReads = (database: DatabaseSync) => {
  database.setAuthorizer((...arguments_) =>
    isPrivateJournalRead(arguments_)
      ? constants.SQLITE_DENY
      : constants.SQLITE_OK,
  );
};

const acquireFixture = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({
    prefix: "maia-observation-wal-",
  });
  const path = join(root, "journal.sqlite");
  const writer = yield* openDatabase(path);
  yield* wrapStoreRead(() => {
    configureDatabase(writer);
    applyMigrations(writer, LATEST_SCHEMA_VERSION, recordedAt);
    Array.from({ length: 9 }, (_, index) => index + 1).forEach((sequence) => {
      append(writer, sequence);
    });
  });
  const reader = yield* openDatabase(path, true);
  yield* wrapStoreRead(() => {
    expect(reader.prepare("PRAGMA journal_mode").get()).toHaveProperty(
      "journal_mode",
      "wal",
    );
    expect(writer.prepare("PRAGMA journal_mode").get()).toHaveProperty(
      "journal_mode",
      "wal",
    );
    denyPrivateReads(reader);
  });
  return { path, reader, root, writer };
});
type Fixture = Effect.Success<typeof acquireFixture>;

const readPage = (database: DatabaseSync, afterCursor: string) =>
  listObservationRecords(database, { afterCursor, limit: 4 });
const cursors = (page: ReturnType<typeof readPage>) =>
  page.map((record) => record.eventCursor);
const prune = (database: DatabaseSync, through: bigint) => {
  database
    .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
    .run(through);
};

const checkpointSchema = Schema.Struct({
  busy: Schema.Int,
  checkpointed: Schema.Int,
  log: Schema.Int,
});
const checkpoint = (database: DatabaseSync, mode: "PASSIVE" | "TRUNCATE") =>
  wrapStoreRead(() =>
    Schema.decodeUnknownSync(checkpointSchema)(
      database.prepare(`PRAGMA wal_checkpoint(${mode})`).get(),
    ),
  );

// 72 KiB, up from 64 KiB: the journal's unique `event_id` index adds one WAL
// frame to every commit, so the fixture's WAL settles at 65,952 B where it
// settled at 65,536 B before and no longer fits the old target.
const WAL_REUSE_TARGET = 72 * 1024;
const WAL_FIXTURE_CEILING = 8 * 1024 * 1024;
const configureCheckpointFixture = (writer: DatabaseSync) =>
  Effect.gen(function* () {
    expect(yield* checkpoint(writer, "TRUNCATE")).toEqual({
      busy: 0,
      checkpointed: 0,
      log: 0,
    });
    yield* wrapStoreRead(() => {
      // Scale the reuse target down and attempt auto-checkpoint after every commit.
      // This fixture does not change the production 64 MiB / 1000-page settings.
      writer.exec(
        `PRAGMA journal_size_limit = ${String(WAL_REUSE_TARGET)}; PRAGMA wal_autocheckpoint = 1;`,
      );
    });
  });

const appendCheckpointBatch = (writer: DatabaseSync, first: number) =>
  wrapStoreRead(() => {
    Array.from({ length: 16 }, (_, index) => first + index).forEach(
      (sequence) => {
        append(writer, sequence, JSON.stringify({ private: "x".repeat(8192) }));
      },
    );
  });

const walBytes = (path: string) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    return Number((yield* filesystem.stat(`${path}-wal`)).size);
  });

const expectCheckpointReleased = (writer: DatabaseSync, path: string) =>
  Effect.gen(function* () {
    const result = yield* checkpoint(writer, "PASSIVE");
    expect(result.busy).toBe(0);
    expect(result.log).toBeGreaterThan(0);
    expect(result.checkpointed).toBe(result.log);
    expect(yield* checkpoint(writer, "TRUNCATE")).toEqual({
      busy: 0,
      checkpointed: 0,
      log: 0,
    });
    expect(yield* walBytes(path)).toBe(0);
  });

const withFixture = <TError>(
  use: (
    fixture: Fixture,
  ) => Effect.Effect<void, TError, FileSystem.FileSystem | Scope.Scope>,
) =>
  Effect.runPromise(
    acquireFixture.pipe(
      Effect.flatMap(use),
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
    ),
  );

describe("observation journal WAL visibility", () => {
  it.each(["autocommit", "caller transaction"] as const)(
    "keeps aggregate revisions and bounds in one view during a writer commit (%s)",
    (ownership) =>
      withFixture(({ reader, writer }) =>
        Effect.sync(() => {
          const identities = [
            "session_one",
            "session_missing",
            "session_one",
          ].map((aggregateId) => ({ aggregateId, aggregateType: "session" }));
          if (ownership === "caller transaction") {
            reader.exec("BEGIN");
            readPage(reader, "0");
          }
          let interleaved = false;
          reader.setAuthorizer((...arguments_) => {
            const [action, table, column] = arguments_;
            if (action !== constants.SQLITE_READ || table !== "domain_events")
              return constants.SQLITE_OK;
            if (isPrivateJournalRead(arguments_)) return constants.SQLITE_DENY;
            if (column === "global_sequence" && !interleaved) {
              // Prepare-time interleaving: the old implementation has already
              // read revisions before preparing its bounds query.
              interleaved = true;
              append(writer, 10);
              prune(writer, 6n);
            }
            return constants.SQLITE_OK;
          });
          const snapshot = readEventJournalSnapshot(reader, identities);
          expect(interleaved).toBe(true);
          expect(writer.isTransaction).toBe(false);
          expect(["9", "10"]).toContain(snapshot.eventCursor);
          expect(snapshot).toEqual({
            aggregates: identities.map((identity) => ({
              ...identity,
              revision:
                identity.aggregateId === "session_missing"
                  ? "0"
                  : snapshot.eventCursor,
            })),
            eventCursor: snapshot.eventCursor,
            oldestAvailableEventCursor:
              snapshot.eventCursor === "9" ? "1" : "7",
          });
          expect(reader.isTransaction).toBe(ownership === "caller transaction");
          if (ownership === "caller transaction") {
            expect(snapshot.eventCursor).toBe("9");
            expect(readEventJournalSnapshot(reader, identities)).toEqual(
              snapshot,
            );
            reader.exec("ROLLBACK");
          }
          denyPrivateReads(reader);
          expect(readEventJournalSnapshot(reader, identities)).toEqual({
            aggregates: identities.map((identity) => ({
              ...identity,
              revision: identity.aggregateId === "session_missing" ? "0" : "10",
            })),
            eventCursor: "10",
            oldestAvailableEventCursor: "7",
          });
          expect(reader.isTransaction).toBe(false);
        }),
      ),
  );

  it.each(["autocommit", "caller transaction"] as const)(
    "preserves transaction ownership after a snapshot failure (%s)",
    (ownership) =>
      withFixture(({ reader }) =>
        Effect.sync(() => {
          const identities = [
            { aggregateId: "session_one", aggregateType: "session" },
          ];
          if (ownership === "caller transaction") reader.exec("BEGIN");
          const before = readEventJournalSnapshot(reader, identities);
          reader.setAuthorizer((action, table) =>
            action === constants.SQLITE_READ && table === "domain_events"
              ? constants.SQLITE_DENY
              : constants.SQLITE_OK,
          );
          expect(() => readEventJournalSnapshot(reader, identities)).toThrow(
            /prohibited/u,
          );
          expect(reader.isTransaction).toBe(ownership === "caller transaction");
          denyPrivateReads(reader);
          expect(() =>
            readEventJournalSnapshot(reader, [
              ...identities,
              { aggregateId: "invalid identity", aggregateType: "session" },
            ]),
          ).toThrow();
          expect(reader.isTransaction).toBe(ownership === "caller transaction");
          expect(readEventJournalSnapshot(reader, identities)).toEqual(before);
          if (ownership === "caller transaction") reader.exec("ROLLBACK");
          expect(reader.isTransaction).toBe(false);
        }),
      ),
  );

  it("does not pin WAL frames while an autocommit page and snapshot remain in memory", () =>
    withFixture(({ path, reader, writer }) =>
      Effect.gen(function* () {
        yield* configureCheckpointFixture(writer);
        const snapshot = yield* wrapStoreRead(() =>
          readEventJournalSnapshot(reader, [
            { aggregateId: "session_one", aggregateType: "session" },
          ]),
        );
        const loaded = yield* Deferred.make<ReturnType<typeof readPage>>();
        const release = yield* Deferred.make<true>();
        const waiting = yield* wrapStoreRead(() => readPage(reader, "0")).pipe(
          Effect.flatMap((page) =>
            Deferred.succeed(loaded, page).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(page),
            ),
          ),
          Effect.forkChild,
        );
        const page = yield* Deferred.await(loaded).pipe(
          Effect.raceFirst(Fiber.join(waiting)),
        );
        expect(cursors(page)).toEqual(["1", "2", "3", "4"]);
        expect(reader.isTransaction).toBe(false);
        yield* appendCheckpointBatch(writer, 10);
        yield* appendCheckpointBatch(writer, 26);
        const bytes = yield* walBytes(path);
        expect(bytes).toBeGreaterThan(0);
        expect(bytes).toBeLessThanOrEqual(WAL_REUSE_TARGET);
        expect(yield* Deferred.isDone(release)).toBe(false);
        yield* expectCheckpointReleased(writer, path);
        yield* Deferred.succeed(release, true);
        expect(yield* Fiber.join(waiting)).toBe(page);
        expect(cursors(page)).toEqual(["1", "2", "3", "4"]);
        expect(JSON.stringify(page)).not.toMatch(/private|command_wal/u);
        expect(snapshot).toEqual({
          aggregates: [
            {
              aggregateId: "session_one",
              aggregateType: "session",
              revision: "9",
            },
          ],
          eventCursor: "9",
          oldestAvailableEventCursor: "1",
        });
        expect(
          (yield* wrapStoreRead(() => readEventJournalSnapshot(reader, [])))
            .eventCursor,
        ).toBe("41");
      }),
    ));

  it.each(["COMMIT", "ROLLBACK", "interrupt"] as const)(
    "observes WAL growth beyond its reuse target until a held reader exits via %s",
    (finish) =>
      withFixture(({ path, writer }) =>
        Effect.gen(function* () {
          yield* configureCheckpointFixture(writer);
          const ready = yield* Deferred.make<{
            readonly page: ReturnType<typeof readPage>;
            readonly reader: DatabaseSync;
          }>();
          const release = yield* Deferred.make<true>();
          const finished = yield* Deferred.make<true>();
          const close = yield* Deferred.make<true>();
          const waiting = yield* Effect.gen(function* () {
            const reader = yield* openDatabase(path, true);
            const page = yield* wrapStoreRead(() => {
              denyPrivateReads(reader);
              reader.exec("BEGIN");
              return readPage(reader, "0");
            });
            yield* Deferred.succeed(ready, { page, reader });
            yield* Deferred.await(release);
            if (finish !== "interrupt") {
              yield* wrapStoreRead(() => {
                reader.exec(finish);
                expect(reader.isTransaction).toBe(false);
                expect(readEventJournalSnapshot(reader, []).eventCursor).toBe(
                  "41",
                );
              });
              yield* Deferred.succeed(finished, true);
              yield* Deferred.await(close);
            }
          }).pipe(Effect.scoped, Effect.forkChild);
          const { page, reader } = yield* Deferred.await(ready).pipe(
            Effect.raceFirst(
              Fiber.join(waiting).pipe(Effect.andThen(Effect.never)),
            ),
          );
          expect(reader.isTransaction).toBe(true);
          yield* appendCheckpointBatch(writer, 10);
          const first = yield* checkpoint(writer, "PASSIVE");
          const firstBytes = yield* walBytes(path);
          expect(first.busy).toBe(0);
          expect(first.checkpointed).toBeLessThan(first.log);
          expect(firstBytes).toBeGreaterThan(WAL_REUSE_TARGET);
          yield* appendCheckpointBatch(writer, 26);
          const second = yield* checkpoint(writer, "PASSIVE");
          const secondBytes = yield* walBytes(path);
          expect(second.busy).toBe(0);
          expect(second.log).toBeGreaterThan(first.log);
          expect(second.checkpointed).toBe(first.checkpointed);
          expect(secondBytes).toBeGreaterThan(firstBytes);
          expect(secondBytes).toBeLessThan(WAL_FIXTURE_CEILING);
          expect(
            (yield* wrapStoreRead(() => readEventJournalSnapshot(reader, [])))
              .eventCursor,
          ).toBe("9");
          expect(cursors(page)).toEqual(["1", "2", "3", "4"]);
          expect(JSON.stringify(page)).not.toMatch(/private|command_wal/u);
          if (finish === "interrupt") yield* Fiber.interrupt(waiting);
          else {
            yield* Deferred.succeed(release, true);
            yield* Deferred.await(finished).pipe(
              Effect.raceFirst(
                Fiber.join(waiting).pipe(Effect.andThen(Effect.never)),
              ),
            );
            expect(reader.isTransaction).toBe(false);
          }
          yield* expectCheckpointReleased(writer, path);
          if (finish !== "interrupt") {
            yield* Deferred.succeed(close, true);
            yield* Fiber.join(waiting);
          }
          expect(() => reader.prepare("SELECT 1")).toThrow(/not open/u);
        }),
      ),
  );

  it("excludes uncommitted pruning and sees the commit on the next autocommit page", () =>
    withFixture(({ reader, writer }) =>
      wrapStoreRead(() => {
        writer.exec("BEGIN IMMEDIATE");
        prune(writer, 6n);
        expect(cursors(readPage(reader, "4"))).toEqual(["5", "6", "7", "8"]);
        expect(readEventJournalSnapshot(reader, [])).toMatchObject({
          eventCursor: "9",
          oldestAvailableEventCursor: "1",
        });
        expect(reader.isTransaction).toBe(false);
        writer.exec("COMMIT");
        expect(() => readPage(reader, "4")).toThrow(/no longer covers/u);
        expect(cursors(readPage(reader, "6"))).toEqual(["7", "8", "9"]);
        expect(reader.isTransaction).toBe(false);
      }),
    ));

  it.each(["COMMIT", "ROLLBACK"] as const)(
    "keeps a reader snapshot stable across a writer %s then refreshes bounds",
    (finish) =>
      withFixture(({ reader, writer }) =>
        wrapStoreRead(() => {
          reader.exec("BEGIN");
          expect(cursors(readPage(reader, "0"))).toEqual(["1", "2", "3", "4"]);
          writer.exec("BEGIN IMMEDIATE");
          prune(writer, 6n);
          expect(cursors(readPage(reader, "4"))).toEqual(["5", "6", "7", "8"]);
          writer.exec(finish);
          expect(writer.isTransaction).toBe(false);
          expect(reader.isTransaction).toBe(true);
          expect(readEventJournalSnapshot(reader, [])).toMatchObject({
            eventCursor: "9",
            oldestAvailableEventCursor: "1",
          });
          expect(cursors(readPage(reader, "4"))).toEqual(["5", "6", "7", "8"]);
          reader.exec("COMMIT");
          expect(reader.isTransaction).toBe(false);
          if (finish === "COMMIT") {
            expect(() => readPage(reader, "4")).toThrow(/no longer covers/u);
            expect(readEventJournalSnapshot(reader, [])).toMatchObject({
              eventCursor: "9",
              oldestAvailableEventCursor: "7",
            });
          } else
            expect(cursors(readPage(reader, "4"))).toEqual([
              "5",
              "6",
              "7",
              "8",
            ]);
        }),
      ),
  );

  it.each([4n, 6n, 9n])(
    "preserves a loaded page after pruning through %s and fences the next read",
    (through) =>
      withFixture(({ reader, writer }) =>
        wrapStoreRead(() => {
          const loaded = readPage(reader, "0");
          const copy = JSON.stringify(loaded);
          expect(reader.isTransaction).toBe(false);
          writer.exec("BEGIN IMMEDIATE");
          prune(writer, through);
          writer.exec("COMMIT");
          expect(append(writer, 10).eventCursor).toBe("10");
          expect(JSON.stringify(loaded)).toBe(copy);
          expect(cursors(loaded)).toEqual(["1", "2", "3", "4"]);
          expect(copy).not.toMatch(/private|command_wal|payloadJson/u);
          if (through === 4n)
            expect(cursors(readPage(reader, "4"))).toEqual([
              "5",
              "6",
              "7",
              "8",
            ]);
          else
            expect(() => readPage(reader, "4")).toThrow(
              /resubscribe without a cursor/u,
            );
          expect(cursors(readPage(reader, "9"))).toEqual(["10"]);
          expect(reader.isTransaction).toBe(false);
        }),
      ),
  );

  it("observes committed pruning through a fresh reader without a durable floor", () =>
    withFixture(({ path, reader, writer }) =>
      Effect.gen(function* () {
        yield* wrapStoreRead(() => {
          expect(cursors(readPage(reader, "0"))).toEqual(["1", "2", "3", "4"]);
          writer.exec("BEGIN IMMEDIATE");
          prune(writer, 9n);
          writer.exec("COMMIT");
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const reopened = yield* openDatabase(path, true);
            yield* wrapStoreRead(() => {
              denyPrivateReads(reopened);
              expect(() => readPage(reopened, "4")).toThrow(
                /no longer covers/u,
              );
              expect(() => readPage(reopened, "0")).toThrow(
                /no longer covers/u,
              );
              expect(readPage(reopened, "9")).toEqual([]);
              expect(readEventJournalSnapshot(reopened, [])).toMatchObject({
                eventCursor: "9",
                oldestAvailableEventCursor: "10",
              });
            });
          }),
        );
      }),
    ));

  it.each(["complete", "interrupt"] as const)(
    "cleans up both connections and the temporary database on %s",
    (finish) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const filesystem = yield* FileSystem.FileSystem;
          const ready = yield* Deferred.make<Fixture>();
          const work = yield* acquireFixture.pipe(
            Effect.tap(({ reader, writer }) =>
              wrapStoreRead(() => {
                reader.exec("BEGIN");
                expect(cursors(readPage(reader, "0"))).toEqual([
                  "1",
                  "2",
                  "3",
                  "4",
                ]);
                writer.exec("BEGIN IMMEDIATE");
                prune(writer, 6n);
              }),
            ),
            Effect.tap((fixture) => Deferred.succeed(ready, fixture)),
            Effect.andThen(finish === "interrupt" ? Effect.never : Effect.void),
            Effect.scoped,
            Effect.forkChild,
          );
          const fixture = yield* Deferred.await(ready).pipe(
            Effect.raceFirst(
              Fiber.join(work).pipe(Effect.andThen(Effect.never)),
            ),
          );
          yield* finish === "interrupt"
            ? Fiber.interrupt(work)
            : Fiber.join(work);
          expect(yield* filesystem.exists(fixture.root)).toBe(false);
          yield* Effect.sync(() => {
            expect(() => fixture.reader.prepare("SELECT 1")).toThrow(
              /not open/u,
            );
            expect(() => fixture.writer.prepare("SELECT 1")).toThrow(
              /not open/u,
            );
          });
        }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
      ),
  );
});
