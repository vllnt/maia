import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Fiber, Option, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  appendEvent,
  retentionMaxBytes,
  rowOverheadBytes,
  runEventPruner,
} from "../../events/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../schema/index.js";

import {
  type EventJournalStatus,
  makeEventJournalDatabaseOperations,
  makeEventJournalStatus,
} from "./event-journal-operations.js";

const recorded = Date.parse("2026-10-01T00:00:00.000Z");
const day = 24 * 60 * 60 * 1000;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, new Date(recorded).toISOString());
  return database;
};

const append = (database: DatabaseSync, count: number): void => {
  Array.from({ length: count }, (_, index) => index).forEach((index) => {
    appendEvent(database, {
      aggregateId: "a",
      aggregateSequence: BigInt(index + 1),
      aggregateType: "session",
      kind: "session.created",
      payloadJson: '{"p":"x"}',
      recordedAt: new Date(recorded).toISOString(),
      version: 1,
    });
  });
};

const healthOf = (status: EventJournalStatus, nowMs: number) =>
  Option.getOrUndefined(status.health(nowMs));

const rowCount = (database: DatabaseSync): number =>
  Number(database.prepare("SELECT count(*) AS n FROM domain_events").get()?.n);

const setup = Effect.gen(function* () {
  const database = openAt(LATEST_SCHEMA_VERSION);
  const semaphore = yield* Semaphore.make(1);
  const status = makeEventJournalStatus(database);
  return {
    database,
    operations: makeEventJournalDatabaseOperations(database, semaphore, {
      status,
    }),
    semaphore,
    status,
  };
});

describe("event journal retention status", () => {
  it.effect("reports the checkpoint as not observed until one ran", () =>
    Effect.gen(function* () {
      const { operations, status } = yield* setup;
      expect(healthOf(status, recorded)).toEqual({ excessBytes: 0 });
      yield* operations.recordEventCheckpoint(true);
      expect(healthOf(status, recorded)).toMatchObject({
        checkpointBlocked: true,
      });
      yield* operations.recordEventCheckpoint(false);
      expect(healthOf(status, recorded)).toMatchObject({
        checkpointBlocked: false,
      });
    }),
  );

  it.effect("reports the excess bytes and the age of the lowest row", () =>
    Effect.gen(function* () {
      const { database, status } = yield* setup;
      append(database, 2);
      expect(healthOf(status, recorded + 5000)).toEqual({
        excessBytes: 0,
        oldestAgeMs: 5000,
      });
      // A clock behind the row reads as age zero.
      expect(healthOf(status, recorded - 1)?.oldestAgeMs).toBe(0);
      const logical = retentionMaxBytes + 123;
      database
        .prepare(
          "UPDATE event_journal_meta SET payload_bytes = ?, row_count = 1",
        )
        .run(logical - rowOverheadBytes);
      expect(healthOf(status, recorded)?.excessBytes).toBe(123);
    }),
  );

  it.effect("reports nothing when the counters are missing, never zeros", () =>
    Effect.gen(function* () {
      const { database, status } = yield* setup;
      database.exec("DELETE FROM event_journal_meta");
      expect(healthOf(status, recorded)).toBeUndefined();
    }),
  );

  it.effect(
    "reports nothing for a closed connection or a schema without counters",
    () =>
      Effect.gen(function* () {
        const { database, status } = yield* setup;
        database.close();
        expect(healthOf(status, recorded)).toBeUndefined();
        const old = openAt(73);
        expect(healthOf(makeEventJournalStatus(old), recorded)).toBeUndefined();
      }),
  );
});

describe("event journal database operations", () => {
  it.effect("holds the Node's writer for a batch", () =>
    Effect.gen(function* () {
      const { database, operations, semaphore } = yield* setup;
      append(database, 3);
      const input = { cutoffMs: recorded + 1, limit: 10, maxBytes: 1 << 30 };
      const batch = yield* semaphore.withPermit(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            operations.pruneEventJournalBatch(input),
          );
          yield* Effect.yieldNow;
          yield* TestClock.adjust("1 second");
          expect(rowCount(database)).toBe(3);
          return fiber;
        }),
      );
      expect(yield* Fiber.join(batch)).toEqual({
        bySize: false,
        checkpointFailed: false,
        deleted: 3,
        more: false,
      });
      expect(rowCount(database)).toBe(0);
    }),
  );

  it.effect(
    "prunes expired rows through the pruner and records a clear checkpoint",
    () =>
      Effect.gen(function* () {
        const { database, operations, status } = yield* setup;
        append(database, 5);
        yield* TestClock.setTime(recorded + 15 * day);
        const fiber = yield* Effect.forkChild(runEventPruner(operations));
        yield* TestClock.adjust("60 seconds");
        expect(rowCount(database)).toBe(0);
        expect(healthOf(status, recorded + 15 * day)).toMatchObject({
          checkpointBlocked: false,
          excessBytes: 0,
        });
        const counters = database
          .prepare("SELECT row_count, payload_bytes FROM event_journal_meta")
          .get();
        expect(Number(counters?.row_count)).toBe(0);
        expect(Number(counters?.payload_bytes)).toBe(0);
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect("keeps rows younger than the age limit", () =>
    Effect.gen(function* () {
      const { database, operations } = yield* setup;
      append(database, 2);
      yield* TestClock.setTime(recorded + 13 * day);
      const fiber = yield* Effect.forkChild(runEventPruner(operations));
      yield* TestClock.adjust("120 seconds");
      expect(rowCount(database)).toBe(2);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

/** The same connection, except that a checkpoint pragma fails. */
const failingCheckpoint = (database: DatabaseSync): DatabaseSync =>
  new Proxy(database, {
    get: (target, property) => {
      if (property === "prepare") {
        return (sql: string) => {
          if (sql.includes("wal_checkpoint")) throw new Error("Injected.");
          return target.prepare(sql);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (value as (...input: unknown[]) => unknown).bind(target)
        : value;
    },
  });

const countersEqualRecount = (database: DatabaseSync): boolean => {
  const meta = database
    .prepare("SELECT row_count, payload_bytes FROM event_journal_meta")
    .get();
  const recount = database
    .prepare(
      "SELECT count(*) AS n, coalesce(sum(length(CAST(payload_json AS BLOB))), 0) AS b FROM domain_events",
    )
    .get();
  return (
    Number(meta?.row_count) === Number(recount?.n) &&
    Number(meta?.payload_bytes) === Number(recount?.b)
  );
};

describe("event journal pruning against SQLite", () => {
  it.effect("keeps a committed delete when the checkpoint after it fails", () =>
    Effect.gen(function* () {
      const { database, semaphore, status } = yield* setup;
      append(database, 4);
      const operations = makeEventJournalDatabaseOperations(
        failingCheckpoint(database),
        semaphore,
        {
          status,
        },
      );
      const batch = yield* operations.pruneEventJournalBatch({
        cutoffMs: recorded + 1,
        limit: 10,
        maxBytes: 1 << 30,
      });
      expect(batch).toEqual({
        bySize: false,
        checkpointFailed: true,
        deleted: 4,
        more: false,
      });
      expect(rowCount(database)).toBe(0);
      expect(countersEqualRecount(database)).toBe(true);
    }),
  );

  it.effect("keeps the counters equal to a recount after an interruption", () =>
    Effect.gen(function* () {
      const { database, operations } = yield* setup;
      append(database, 2500);
      yield* TestClock.setTime(recorded + 15 * day);
      const fiber = yield* Effect.forkChild(runEventPruner(operations));
      // The first batch ran and the pruner yields; the journal is partly pruned.
      yield* TestClock.adjust("60 seconds");
      yield* Fiber.interrupt(fiber);
      const left = rowCount(database);
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(2500);
      expect(countersEqualRecount(database)).toBe(true);
      yield* TestClock.adjust("5 minutes");
      expect(rowCount(database)).toBe(left);
    }),
  );

  it.effect(
    "deletes one batch of expired rows per run, not the whole backlog",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        append(database, 3500);
        yield* TestClock.setTime(recorded + 15 * day);
        const fiber = yield* Effect.forkChild(runEventPruner(operations));
        yield* TestClock.adjust("60 seconds");
        expect(rowCount(database)).toBe(2500);
        expect(countersEqualRecount(database)).toBe(true);
        // The rest waits for the next run: a wrong clock cannot empty the journal at once.
        yield* TestClock.adjust("59 seconds");
        expect(rowCount(database)).toBe(2500);
        yield* TestClock.adjust("1 second");
        expect(rowCount(database)).toBe(1500);
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect("sees a pinned reader block the checkpoint, then clear", () =>
    Effect.gen(function* () {
      const directory = mkdtempSync(join(tmpdir(), "maia-prune-"));
      const database = new DatabaseSync(join(directory, "node.db"));
      const reader = new DatabaseSync(join(directory, "node.db"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          reader.close();
          database.close();
          rmSync(directory, { force: true, recursive: true });
        }),
      );
      configureDatabase(database);
      applyMigrations(
        database,
        LATEST_SCHEMA_VERSION,
        new Date(recorded).toISOString(),
      );
      append(database, 50);
      const semaphore = yield* Semaphore.make(1);
      const status = makeEventJournalStatus(database);
      const operations = makeEventJournalDatabaseOperations(
        database,
        semaphore,
        {
          status,
        },
      );
      yield* TestClock.setTime(recorded + 15 * day);
      reader.exec("BEGIN");
      reader.prepare("SELECT count(*) FROM domain_events").get();
      const fiber = yield* Effect.forkChild(runEventPruner(operations));
      yield* TestClock.adjust("60 seconds");
      expect(healthOf(status, recorded + 15 * day)).toMatchObject({
        checkpointBlocked: true,
      });
      reader.exec("COMMIT");
      yield* TestClock.adjust("10 seconds");
      expect(healthOf(status, recorded + 15 * day)).toMatchObject({
        checkpointBlocked: false,
      });
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.scoped),
  );
});
