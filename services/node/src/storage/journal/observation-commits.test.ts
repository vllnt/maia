import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Deferred, Effect, FileSystem, Metric, type Scope } from "effect";
import { describe, expect, it } from "vitest";

import { NodeDatabase } from "../database/index.js";
import { applyMigrations, LATEST_SCHEMA_VERSION } from "../schema/index.js";

import {
  appendFollowUpEventWithMutation,
  commitCommand,
  commitCommandInCurrentTransaction,
  commitCommandWithMutation,
  commitCommandWithReceiptMutation,
  getAggregateRevision,
  type PersistedCommand,
} from "./journal.js";
import {
  makeObservationCommitSignal,
  type ObservationCommitSignal,
} from "./observation-commits.js";

const recordedAt = "2026-10-01T00:00:00.000Z";
const aggregateId = "session_signal";
const WAKE_DEADLINE = "2 seconds";
const sourceCommandId = "command_source";

const command = (
  database: DatabaseSync,
  commandId: string,
): PersistedCommand => ({
  actorId: "actor_local",
  aggregateId,
  aggregateType: "session",
  commandId,
  eventPayloadJson: "{}",
  eventType: "session.updated",
  expectedRevision: BigInt(
    getAggregateRevision(database, { aggregateId, aggregateType: "session" }) ??
      "0",
  ),
  method: "session.update",
  requestDigest: createHash("sha256").update(commandId).digest("hex"),
  resultJson: "{}",
  targetId: aggregateId,
  targetType: "session",
});

const noExtraRows = (): void => {
  // The journal append is the whole write under test.
};

const followUp = (database: DatabaseSync, commandId: string) => ({
  database,
  event: {
    aggregateId,
    aggregateType: "session",
    commandId,
    eventPayloadJson: "{}",
    eventType: "session.followed_up",
    expectedRevision: BigInt(
      getAggregateRevision(database, {
        aggregateId,
        aggregateType: "session",
      }) ?? "0",
    ),
  },
  mutate: noExtraRows,
  recordedAt,
});

const acquireSignal = Effect.gen(function* () {
  const database = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const opened = new DatabaseSync(":memory:");
      applyMigrations(opened, LATEST_SCHEMA_VERSION, recordedAt);
      return opened;
    }),
    (opened) =>
      Effect.sync(() => {
        opened.close();
      }),
  );
  const signal = yield* makeObservationCommitSignal(database);
  return { database, signal };
});

const runSignal = <TValue, TError>(
  use: (fixture: {
    readonly database: DatabaseSync;
    readonly signal: ObservationCommitSignal;
  }) => Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  Effect.runPromise(
    acquireSignal.pipe(
      Effect.flatMap(use),
      Effect.scoped,
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

// Starts a reader that waits past the current generation, as an idle stream does.
const waitingReader = (signal: ObservationCommitSignal) =>
  Effect.gen(function* () {
    const seen = yield* signal.generation;
    const woken = yield* Deferred.make<true>();
    const fiber = yield* signal.awaitAfter(seen).pipe(
      Effect.andThen(Deferred.succeed(woken, true)),
      // Waiting before the caller continues, as an idle stream is.
      Effect.forkScoped({ startImmediately: true }),
    );
    return { fiber, seen, woken };
  });

const expectWoken = (
  signal: ObservationCommitSignal,
  reader: Effect.Success<ReturnType<typeof waitingReader>>,
) =>
  Effect.gen(function* () {
    yield* Deferred.await(reader.woken).pipe(Effect.timeout(WAKE_DEADLINE));
    expect(yield* signal.generation).toBeGreaterThan(reader.seen);
  });

const wakeOutcome = (outcome: string) =>
  Metric.snapshot.pipe(
    Effect.map((snapshots) => {
      const wakes = snapshots.find(
        ({ id }) => id === "maia_node_observation_commit_wakes_total",
      );
      return wakes?.type === "Frequency"
        ? (wakes.state.occurrences.get(outcome) ?? 0)
        : 0;
    }),
  );

// A deterministic barrier: the pump has handled `count` appends.
const awaitWakes = (outcome: string, count: number) =>
  wakeOutcome(outcome).pipe(
    Effect.tap(() => Effect.yieldNow),
    Effect.repeat({ until: (handled) => handled >= count }),
    Effect.timeout(WAKE_DEADLINE),
  );

describe("observation commit signal", () => {
  it("wakes a waiting reader after the writer's transaction commits", () =>
    runSignal(({ database, signal }) =>
      Effect.gen(function* () {
        const reader = yield* waitingReader(signal);
        yield* Effect.sync(() => {
          database.exec("BEGIN IMMEDIATE");
          commitCommandInCurrentTransaction(
            database,
            command(database, "command_signal_sync"),
            recordedAt,
          );
          // Still inside the writer's transaction: nothing has resumed yet.
          expect(Deferred.isDoneUnsafe(reader.woken)).toBe(false);
          database.exec("COMMIT");
        });
        yield* expectWoken(signal, reader);
      }),
    ));

  it("never wakes a reader while the appending transaction is open", () =>
    runSignal(({ database, signal }) =>
      Effect.gen(function* () {
        const reader = yield* waitingReader(signal);
        yield* Effect.sync(() => {
          database.exec("BEGIN IMMEDIATE");
          commitCommandInCurrentTransaction(
            database,
            command(database, "command_signal_open"),
            recordedAt,
          );
        });
        // The pump handles that append while the transaction spans this yield.
        yield* awaitWakes("skipped_open_transaction", 1);
        expect(Deferred.isDoneUnsafe(reader.woken)).toBe(false);
        expect(yield* signal.generation).toBe(reader.seen);
        yield* Effect.sync(() => {
          database.exec("COMMIT");
        });
        // The heartbeat re-read covers that commit; the next append wakes.
        yield* Effect.sync(() =>
          commitCommand(
            database,
            command(database, "command_signal_after_open"),
            recordedAt,
          ),
        );
        yield* expectWoken(signal, reader);
      }),
    ));

  it("coalesces a burst of commits into one wake", () =>
    runSignal(({ database, signal }) =>
      Effect.gen(function* () {
        const reader = yield* waitingReader(signal);
        yield* Effect.sync(() => {
          Array.from({ length: 500 }, (_, index) =>
            commitCommand(
              database,
              command(database, `command_signal_burst_${String(index)}`),
              recordedAt,
            ),
          );
        });
        yield* expectWoken(signal, reader);
        expect(yield* wakeOutcome("published")).toBe(1);
        expect(yield* signal.generation).toBe(reader.seen + 1);
      }),
    ));

  it("completes at once for a reader that already missed a commit", () =>
    runSignal(({ database, signal }) =>
      Effect.gen(function* () {
        const seen = yield* signal.generation;
        const reader = yield* waitingReader(signal);
        yield* Effect.sync(() =>
          commitCommand(
            database,
            command(database, "command_signal_missed"),
            recordedAt,
          ),
        );
        yield* expectWoken(signal, reader);
        yield* signal.awaitAfter(seen).pipe(Effect.timeout("10 millis"));
      }),
    ));

  it("ignores writes that observe.events cannot see", () =>
    runSignal(({ database, signal }) =>
      Effect.gen(function* () {
        const reader = yield* waitingReader(signal);
        yield* Effect.sync(() => {
          database
            .prepare(
              `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
               VALUES ('session', 'session_unrelated', 1)`,
            )
            .run();
        });
        // The pump would handle a mark from that write before this turn ends.
        yield* Effect.yieldNow;
        expect(Deferred.isDoneUnsafe(reader.woken)).toBe(false);
        yield* Effect.sync(() =>
          commitCommand(
            database,
            command(database, "command_signal_control"),
            recordedAt,
          ),
        );
        yield* expectWoken(signal, reader);
        expect(yield* wakeOutcome("published")).toBe(1);
        expect(yield* signal.generation).toBe(reader.seen + 1);
      }),
    ));

  // Every path that appends records observe.events reads must wake readers.
  // The trigger sits on the table, so a new writer cannot forget to signal.
  it.each([
    {
      label: "commitCommand",
      write: (database: DatabaseSync) => {
        commitCommand(database, command(database, "command_w1"), recordedAt);
      },
    },
    {
      label: "commitCommandWithMutation",
      write: (database: DatabaseSync) => {
        commitCommandWithMutation({
          database,
          input: command(database, "command_w2"),
          mutate: noExtraRows,
          recordedAt,
        });
      },
    },
    {
      label: "commitCommandWithReceiptMutation",
      write: (database: DatabaseSync) => {
        commitCommandWithReceiptMutation({
          database,
          input: command(database, "command_w3"),
          mutateAfterReceipt: noExtraRows,
          receiptId: "receipt_w3",
          recordedAt,
        });
      },
    },
    {
      label: "commitCommandInCurrentTransaction",
      write: (database: DatabaseSync) => {
        database.exec("BEGIN IMMEDIATE");
        commitCommandInCurrentTransaction(
          database,
          command(database, "command_w4"),
          recordedAt,
        );
        database.exec("COMMIT");
      },
    },
    {
      label: "appendFollowUpEventWithMutation",
      write: (database: DatabaseSync) => {
        appendFollowUpEventWithMutation(followUp(database, sourceCommandId));
      },
    },
    {
      label: "appendFollowUpEventWithMutation in a caller transaction",
      write: (database: DatabaseSync) => {
        database.exec("BEGIN IMMEDIATE");
        appendFollowUpEventWithMutation(followUp(database, sourceCommandId));
        database.exec("COMMIT");
      },
    },
    {
      label: "a direct INSERT INTO domain_events",
      write: (database: DatabaseSync) => {
        database
          .prepare(
            `INSERT INTO domain_events(
              aggregate_type, aggregate_id, aggregate_sequence, event_type,
              payload_json, recorded_at, command_id
            ) VALUES ('terminal', 'terminal_direct', 1, 'terminal.updated',
              '{}', ?, ?)`,
          )
          .run(recordedAt, sourceCommandId);
      },
    },
  ])("wakes readers for $label", ({ write }) =>
    runSignal(({ database, signal }) =>
      Effect.gen(function* () {
        // Follow-up events reference an existing command receipt.
        yield* Effect.sync(() =>
          commitCommand(
            database,
            command(database, sourceCommandId),
            recordedAt,
          ),
        );
        // Let that commit's wake pass, leaving `write` as the sole waker.
        yield* awaitWakes("published", 1);
        const reader = yield* waitingReader(signal);
        expect(reader.seen).toBe(1);
        yield* Effect.sync(() => {
          write(database);
        });
        yield* expectWoken(signal, reader);
      }),
    ),
  );

  it("signals commits made through the Node database resource", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const filesystem = yield* FileSystem.FileSystem;
        const root = yield* filesystem.makeTempDirectoryScoped({
          prefix: "maia-observation-commits-",
        });
        const resource = yield* Effect.acquireRelease(
          (yield* NodeDatabase).acquire({
            connectionDescriptorPath: join(root, "connection.json"),
            credentialPath: join(root, "auth.token"),
            databasePath: join(root, "maia.sqlite"),
            endpointAddress: join(root, "node.sock"),
            lockPath: join(root, "instance.lock"),
            observabilityPath: join(root, "events.ndjson"),
            profile: "test",
            runtimeDirectory: root,
            stateDirectory: root,
            transport: "unix",
          }),
          (opened) => opened.release.pipe(Effect.orDie),
        );
        const reader = yield* waitingReader(resource.observationCommits);
        yield* resource.commit({
          actorId: "actor_local",
          aggregateId,
          aggregateType: "session",
          commandId: "command_resource",
          eventPayloadJson: "{}",
          eventType: "session.updated",
          expectedRevision: 0n,
          method: "session.update",
          requestDigest: "0".repeat(64),
          resultJson: "{}",
          targetId: aggregateId,
          targetType: "session",
        });
        yield* expectWoken(resource.observationCommits, reader);
      }).pipe(
        Effect.scoped,
        Effect.provide(NodeDatabase.layer),
        Effect.provide(NodeFileSystem.layer),
      ),
    ));
});

const sourceRoot = join(import.meta.dirname, "../..");
const productionSource = (path: string): boolean =>
  path.endsWith(".ts") &&
  !path.endsWith(".d.ts") &&
  !/\.test(?:-support)?\.ts$|\.integration-support\.ts$/u.test(path) &&
  !path.split("/").includes("testing");

const readProductionSources = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const paths = yield* filesystem.readDirectory(sourceRoot, {
    recursive: true,
  });
  return yield* Effect.forEach(
    paths.filter(productionSource).toSorted(),
    (path) =>
      filesystem
        .readFileString(join(sourceRoot, path))
        .pipe(Effect.map((text) => ({ path, text }))),
  );
}).pipe(Effect.provide(NodeFileSystem.layer));

const opensConnection = (text: string): boolean =>
  /new\s+[\w.]*(?:DatabaseSync|databaseConstructor)\s*\(/u.test(text);
const appendsJournal = (text: string): boolean =>
  /(?:INSERT(?:\s+OR\s+\w+)?|REPLACE)\s+INTO\s+["`[]?(?:main\.)?domain_events/iu.test(
    text,
  );

describe("observation commit writers", () => {
  // The signal lives on the Node resource connection. A journal append on any
  // other connection would reach readers at their next heartbeat, not at once.
  it("appends the journal on the connection that signals readers", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const sources = yield* readProductionSources;
        const connections = sources
          .filter(({ text }) => opensConnection(text))
          .map(({ path }) => path);
        expect(connections).toEqual([
          // Writes integration authorization tables alone; checked below.
          "runtime/process/resource/integration-authorization-manager.ts",
          // Opens a migration backup without write access to verify it.
          "storage/database/files.ts",
          // Opens the database file without write access to report compatibility.
          "storage/database/inspect.ts",
          // The Node resource connection; acquires the commit signal.
          "storage/database/node-database.ts",
        ]);
        expect(
          sources
            .filter(({ text }) => appendsJournal(text))
            .map(({ path }) => path),
        ).toEqual([
          "session/turn/storage/interrupt.ts",
          "storage/journal/journal.ts",
          "terminal/storage/live/recovery.ts",
        ]);
        const authorizationSources = sources.filter(({ path }) =>
          path.startsWith("runtime/process/resource/integration-authorization"),
        );
        expect(authorizationSources.length).toBeGreaterThan(1);
        expect(
          authorizationSources
            .filter(({ text }) =>
              /domain_events|journal(?:\/index)?\.js|commitCommand|appendFollowUpEvent/u.test(
                text,
              ),
            )
            .map(({ path }) => path),
        ).toEqual([]);
        const backup = sources.find(
          ({ path }) => path === "storage/database/files.ts",
        );
        expect(backup?.text).toMatch(/readOnly:\s*true/u);
        const resource = sources.find(
          ({ path }) => path === "storage/database/node-database.ts",
        );
        expect(resource?.text).toContain("acquireObservationCommits(database)");
      }),
    ));
});
