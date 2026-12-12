import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Semaphore } from "effect";
import { expect } from "vitest";

import { wrapStoreWrite } from "../storage/journal/index.js";
import { configureDatabase } from "../storage/schema/index.js";
import {
  inImmediateTransaction,
  onBeforeCommit,
  storeConnection,
} from "../storage/transaction/index.js";

import { sqliteCoordinationStoreLayer } from "./sqlite.js";
import { CoordinationStore } from "./store.js";
import {
  type ConformanceHarness,
  coordinationStoreConformance,
} from "./testing/conformance.js";

const temporaryLocation = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-store-"))),
  (directory) =>
    Effect.sync(() => {
      rmSync(directory, { force: true, recursive: true });
    }),
).pipe(Effect.map((directory) => join(directory, "node.sqlite")));

const openDatabase = (location: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const database = new DatabaseSync(location);
      configureDatabase(database);
      return database;
    }),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

/**
 * A writer in another process opens the database, rewrites the store's rows
 * inside `BEGIN IMMEDIATE` with a one-page cache so the uncommitted pages
 * spill into the WAL, and then kills itself before it commits.
 */
const CRASH_SCRIPT = `
const { DatabaseSync } = require("node:sqlite");
const [location, namespace, key, revision, owner, sequence] = process.argv.slice(1);
const database = new DatabaseSync(location);
database.exec("PRAGMA cache_size = 1");
database.exec("BEGIN IMMEDIATE");
database.prepare("UPDATE coordination_records SET revision = ?, value = 'crashed' WHERE namespace = ? AND key = ?").run(BigInt(revision), namespace, key);
database.prepare("UPDATE coordination_sequences SET value = ? WHERE owner = ?").run(BigInt(sequence), owner);
const pad = database.prepare("INSERT INTO coordination_records(namespace, key, revision, value) VALUES ('crash-padding', ?, 1, ?)");
for (let index = 0; index < 400; index += 1) pad.run(String(index), "x".repeat(1024));
process.kill(process.pid, "SIGKILL");
`;

const harness: ConformanceHarness = {
  crashMidTransaction: (location, input) =>
    Effect.sync(() => {
      const result = spawnSync(
        process.execPath,
        [
          "-e",
          CRASH_SCRIPT,
          location,
          input.record.namespace,
          input.record.key,
          input.revision.toString(),
          input.owner,
          input.sequence.toString(),
        ],
        { encoding: "utf8" },
      );
      expect(result.stderr).toBe("");
      expect(result.signal).toBe("SIGKILL");
      expect(statSync(`${location}-wal`).size).toBeGreaterThan(400 * 1024);
    }),
  location: temporaryLocation,
  open: (location) =>
    Layer.unwrap(
      Effect.gen(function* () {
        const database = yield* openDatabase(location);
        const writeLock = yield* Semaphore.make(1);
        return sqliteCoordinationStoreLayer({
          database: storeConnection(database),
          writeLock,
        });
      }),
    ),
};

describe("SQLite coordination store conformance", () => {
  coordinationStoreConformance.forEach((conformance) => {
    it.effect(conformance.name, () => conformance.run(harness));
  });
});

const SQLITE_BUSY = 5;
const PRIMARY_RESULT_CODES = 256;
const isBusy = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "errcode" in error &&
  typeof error.errcode === "number" &&
  error.errcode % PRIMARY_RESULT_CODES === SQLITE_BUSY;

/** The longest event-loop delay the test tolerates while the port transaction yields. */
const STALL_THRESHOLD_MILLISECONDS = 50;

describe("one writer on the Node's connection", () => {
  it.live(
    "holds a legacy write until a yielding port transaction commits",
    () =>
      Effect.gen(function* () {
        const location = yield* temporaryLocation;
        const database = yield* openDatabase(location);
        const writeLock = yield* Semaphore.make(1);
        const log: string[] = [];
        const errors: unknown[] = [];
        yield* Effect.sync(() => {
          database.exec(
            "CREATE TABLE legacy_writes (note TEXT NOT NULL) STRICT",
          );
          onBeforeCommit(database, () => {
            log.push("commit");
          });
        });
        const legacyWrite = wrapStoreWrite(writeLock, Effect.void, () => {
          inImmediateTransaction(database, () => {
            log.push("legacy");
            database
              .prepare("INSERT INTO legacy_writes(note) VALUES ('legacy')")
              .run();
          });
        }).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              errors.push(error);
            }),
          ),
        );
        const histogram = monitorEventLoopDelay({ resolution: 5 });
        histogram.enable();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            histogram.disable();
          }),
        );
        const bodyStarted = yield* Deferred.make<boolean>();
        const openDuringYield: boolean[] = [];
        yield* Effect.gen(function* () {
          const store = yield* CoordinationStore;
          const port = yield* Effect.forkChild(
            store
              .transaction((transaction) =>
                Effect.gen(function* () {
                  log.push("port-start");
                  yield* transaction.compareAndSet({
                    expectedRevision: 0n,
                    key: { key: "probe", namespace: "concurrency" },
                    value: "port",
                  });
                  yield* Deferred.succeed(bodyStarted, true);
                  yield* Effect.yieldNow;
                  yield* Effect.sleep("50 millis");
                  openDuringYield.push(database.isTransaction);
                  yield* transaction.nextSequence("concurrency");
                  log.push("port-end");
                }),
              )
              .pipe(
                Effect.tapError((error) =>
                  Effect.sync(() => {
                    errors.push(error);
                  }),
                ),
              ),
          );
          yield* Deferred.await(bodyStarted);
          const legacy = yield* Effect.forkChild(legacyWrite);
          yield* Effect.yieldNow;
          openDuringYield.push(database.isTransaction);
          yield* Fiber.join(port);
          yield* Fiber.join(legacy);
        }).pipe(
          Effect.provide(
            sqliteCoordinationStoreLayer({
              database: storeConnection(database),
              writeLock,
            }),
          ),
        );
        expect(errors.filter(isBusy)).toEqual([]);
        expect(errors).toEqual([]);
        expect(openDuringYield).toEqual([false, false]);
        expect(log).toEqual([
          "commit",
          "port-start",
          "port-end",
          "commit",
          "legacy",
          "commit",
        ]);
        expect(histogram.max / 1_000_000).toBeLessThan(
          STALL_THRESHOLD_MILLISECONDS,
        );
      }),
  );
});
