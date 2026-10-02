import { createHash } from "node:crypto";
import { constants, DatabaseSync } from "node:sqlite";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OBSERVATION_HEARTBEAT_MS,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  type NodeApiObservationFrame,
  type NodeApiObservationScope,
} from "@maiaos/protocol";
import { subscribeNodeApiObservations } from "@maiaos/sdk/node";
import { Deferred, Effect, Fiber, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  commitCommand,
  getAggregateRevision,
  listObservationRecords,
  readEventJournalSnapshot,
} from "../../storage/journal/journal.js";
import { makeObservationCommitSignal } from "../../storage/journal/observation-commits.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "../../storage/journal/sqlite-integer.js";
import { wrapStoreRead } from "../../storage/journal/store-effect.js";
import {
  applyMigrations,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/migrations.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../errors/index.js";

import { NodeApiServer, type NodeApiServerInput } from "./server.js";

const recordedAt = "2026-09-04T00:00:00.000Z";
const instanceId = "instance_sqlite_replay";
const token = "a".repeat(43);
const scopes: readonly NodeApiObservationScope[] = [
  { aggregateId: "session_one", aggregateType: "session", kind: "aggregate" },
];
const batchSize = 4;

type PageRead = {
  readonly afterCursor: string;
  readonly cursors: readonly string[];
  readonly limit: number;
};

const databaseFixture = Effect.acquireRelease(
  Effect.sync(() => new DatabaseSync(":memory:")),
  (database) =>
    Effect.sync(() => {
      database.close();
    }),
).pipe(
  Effect.tap((database) =>
    Effect.sync(() => {
      applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
    }),
  ),
);

const acquireFixture = Effect.gen(function* () {
  const database = yield* databaseFixture;
  const reads = yield* Ref.make<readonly PageRead[]>([]);
  const beforePage = yield* Ref.make<
    (cursor: string) => Effect.Effect<void, NodeRuntimeError>
  >(() => Effect.void);
  // The production commit signal: fixture appends wake idle readers at once.
  const observationCommits = yield* makeObservationCommitSignal(database);
  const port: NodeApiServerInput["database"] = {
    listObservationRecords: (input) =>
      Ref.get(beforePage).pipe(
        Effect.flatMap((before) => before(input.afterCursor)),
        Effect.andThen(
          wrapStoreRead(() => listObservationRecords(database, input)),
        ),
        Effect.tap((records) =>
          Ref.update(reads, (pages) => [
            ...pages,
            {
              ...input,
              cursors: records.map((record) => record.eventCursor),
            },
          ]),
        ),
      ),
    observationCommits,
    readEventJournalSnapshot: (identities) =>
      wrapStoreRead(() => readEventJournalSnapshot(database, identities)),
  };
  const server = yield* (yield* NodeApiServer).acquire({
    cursorSigningKey: Buffer.alloc(32, 17),
    database: port,
    executeRequest: () =>
      Effect.fail(
        makeNodeRuntimeError("internal_error", "Unexpected fixture operation."),
      ),
    instanceId,
    localCredential: token,
    requestForce: Effect.void,
    requestStop: Effect.void,
  });
  return { beforePage, database, origin: server.origin, reads };
});
type Fixture = Effect.Success<typeof acquireFixture>;

const withFixture = <TValue, TError>(
  use: (fixture: Fixture) => Effect.Effect<TValue, TError>,
) =>
  Effect.runPromise(
    acquireFixture.pipe(
      Effect.flatMap(use),
      Effect.scoped,
      Effect.provide(NodeApiServer.layer),
      Effect.provide(TestClock.layer()),
    ),
  );

const appendEvents = (
  database: DatabaseSync,
  aggregateIds: readonly string[],
) =>
  Effect.try({
    catch: (cause) => new Error("Fixture journal append failed.", { cause }),
    try: () =>
      aggregateIds.map((aggregateId) => {
        const commandId = `command_seed_${(BigInt(readEventJournalSnapshot(database, []).eventCursor) + 1n).toString()}`;
        return commitCommand(
          database,
          {
            actorId: "actor_local",
            aggregateId,
            aggregateType: "session",
            commandId,
            eventPayloadJson: JSON.stringify({
              private: "private_replay_content",
            }),
            eventType: "session.updated",
            expectedRevision: BigInt(
              getAggregateRevision(database, {
                aggregateId,
                aggregateType: "session",
              }) ?? "0",
            ),
            method: "session.update",
            requestDigest: createHash("sha256").update(commandId).digest("hex"),
            resultJson: "{}",
            targetId: aggregateId,
            targetType: "session",
          },
          recordedAt,
        );
      }),
  });

const denyPrivateReads = (database: DatabaseSync) =>
  Effect.sync(() => {
    database.setAuthorizer((action, table, column) =>
      action === constants.SQLITE_READ &&
      table === "domain_events" &&
      (column === "payload_json" || column === "command_id")
        ? constants.SQLITE_DENY
        : constants.SQLITE_OK,
    );
  });

type ReadOptions = {
  readonly afterCursor?: string;
  readonly count: number;
  readonly maxBatchRecords?: number;
  readonly onFrame?: (frame: NodeApiObservationFrame) => Effect.Effect<void>;
  readonly scopes?: readonly NodeApiObservationScope[];
};

// Use the public SDK transport with an explicit native WebSocket factory.
// Wait for the peer close before mutating the fixture or opening another stream.
const readFrames = (origin: string, options: ReadOptions) =>
  Effect.gen(function* () {
    const closed = yield* Deferred.make<true>();
    const frames = yield* Stream.fromAsyncIterable(
      subscribeNodeApiObservations({
        credential: token,
        endpoint: {
          observationPath: NODE_API_OBSERVATION_PATH,
          operationPath: NODE_API_OPERATION_PATH,
          origin,
          transport: "http-websocket",
        },
        subscribe: {
          kind: "subscribe",
          messageId: "observation_sqlite_replay",
          operationId: "observe.events",
          parameters: {
            ...(options.afterCursor === undefined
              ? {}
              : { afterCursor: options.afterCursor }),
            maxBatchRecords: options.maxBatchRecords ?? batchSize,
            scopes: options.scopes ?? scopes,
          },
          protocolVersion: MAIA_PROTOCOL_VERSION,
          schemaVersion: NODE_API_SCHEMA_VERSION,
        },
        webSocketFactory: (url, protocols) => {
          const socket = new WebSocket(url, [...protocols]);
          socket.addEventListener(
            "close",
            () => {
              Deferred.doneUnsafe(closed, Effect.succeed(true));
            },
            { once: true },
          );
          return socket;
        },
      }),
      (error) => error,
    ).pipe(
      Stream.take(options.count),
      Stream.tap(options.onFrame ?? (() => Effect.void)),
      Stream.runCollect,
    );
    yield* Deferred.await(closed);
    return frames;
  });

const requireSnapshot = (frames: readonly NodeApiObservationFrame[]) => {
  const frame = frames[0];
  if (frame?.kind !== "snapshot") throw new Error("Expected a snapshot.");
  return frame;
};

const requireEvents = (frames: readonly NodeApiObservationFrame[]) =>
  frames.map((frame) => {
    if (frame.kind !== "event") throw new Error("Expected an event page.");
    return frame;
  });

const expectIdentity = (frames: readonly NodeApiObservationFrame[]) => {
  expect(new Set(frames.map((frame) => frame.streamId)).size).toBe(1);
  expect(frames.map((frame) => frame.sequence)).toEqual(
    frames.map((_, index) => String(index + 1)),
  );
  expect(
    frames.every(
      (frame) => frame.correlationId === "observation_sqlite_replay",
    ),
  ).toBe(true);
  expect(JSON.stringify(frames)).not.toMatch(
    /private_replay_content|payloadJson|command_seed/u,
  );
};

const repeated = (count: number, aggregateId = "session_one") =>
  Array.from({ length: count }, () => aggregateId);

const prunePrefix = (database: DatabaseSync, cursor: bigint) =>
  Effect.sync(() => {
    database
      .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
      .run(cursor);
  });

// Appends while observation reads stay denied private journal columns.
const appendWhileObserved = (
  database: DatabaseSync,
  aggregateIds: readonly string[],
) =>
  Effect.sync(() => {
    database.setAuthorizer(() => constants.SQLITE_OK);
  }).pipe(
    Effect.andThen(appendEvents(database, aggregateIds)),
    Effect.ensuring(denyPrivateReads(database)),
  );

// Resolves once the reader has finished this exact page read. Its own limit
// tells it apart from the closing snapshot stream. A later commit then reaches
// it through the commit wake alone.
const awaitPageRead = (fixture: Fixture, expected: PageRead) =>
  Ref.get(fixture.reads).pipe(
    Effect.tap(() => Effect.yieldNow),
    Effect.repeat({
      until: (pages) =>
        pages.some(
          (page) =>
            page.afterCursor === expected.afterCursor &&
            page.limit === expected.limit &&
            page.cursors.join(",") === expected.cursors.join(","),
        ),
    }),
  );

describe("Node API live commit wake through the SDK", () => {
  const wakeBatchSize = batchSize - 1;

  it("wakes an idle reader at commit and keeps the heartbeat deadline", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const snapshot = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        yield* denyPrivateReads(fixture.database);
        yield* Ref.set(fixture.reads, []);
        const received = yield* Ref.make<readonly NodeApiObservationFrame[]>(
          [],
        );
        const reading = yield* readFrames(fixture.origin, {
          afterCursor: snapshot.checkpoint.cursor,
          count: 2,
          maxBatchRecords: wakeBatchSize,
          onFrame: (frame) =>
            Ref.update(received, (frames) => [...frames, frame]),
        }).pipe(Effect.forkChild);
        yield* awaitPageRead(fixture, {
          afterCursor: "0",
          cursors: [],
          limit: wakeBatchSize,
        });
        // The Effect test clock stays frozen, so the commit alone can wake it.
        yield* appendWhileObserved(fixture.database, ["session_one"]);
        yield* Ref.get(received).pipe(
          Effect.tap(() => Effect.yieldNow),
          Effect.repeat({ until: (frames) => frames.length > 0 }),
        );
        expect(requireEvents(yield* Ref.get(received))[0]).toMatchObject({
          checkpoint: { eventCursor: "1" },
          data: { records: [{ aggregateId: "session_one", eventCursor: "1" }] },
          sequence: "1",
        });
        // A filtered commit wakes the reader but cannot defer the heartbeat,
        // which still falls due 5 s after the event frame.
        yield* TestClock.adjust(NODE_API_OBSERVATION_HEARTBEAT_MS - 2000);
        yield* appendWhileObserved(fixture.database, ["session_other"]);
        yield* awaitPageRead(fixture, {
          afterCursor: "1",
          cursors: ["2"],
          limit: wakeBatchSize,
        });
        yield* TestClock.adjust(1999);
        expect(yield* Ref.get(received)).toHaveLength(1);
        yield* TestClock.adjust(1);
        const frames = yield* Fiber.join(reading);
        expectIdentity(frames);
        expect(frames.map((frame) => frame.kind)).toEqual([
          "event",
          "heartbeat",
        ]);
        expect(frames[1]).toMatchObject({
          checkpoint: { eventCursor: "2" },
          sequence: "2",
          terminal: false,
        });
        expect(
          (yield* Ref.get(fixture.reads))
            .filter((page) => page.limit === wakeBatchSize)
            .slice(0, 2),
        ).toEqual([
          { afterCursor: "0", cursors: [], limit: wakeBatchSize },
          { afterCursor: "0", cursors: ["1"], limit: wakeBatchSize },
        ]);
      }).pipe(
        Effect.raceFirst(
          TestClock.withLive(Effect.sleep("3 seconds")).pipe(
            Effect.andThen(
              Effect.fail(new Error("Commit wake fixture timed out.")),
            ),
          ),
        ),
      ),
    ));
});

describe("Node API filtered-page heartbeat checkpoints through the SDK", () => {
  it("publishes filtered progress at the heartbeat deadline and resumes from that signed cursor", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const snapshot = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        yield* appendEvents(fixture.database, repeated(8, "session_other"));
        yield* denyPrivateReads(fixture.database);
        yield* Ref.set(fixture.reads, []);
        const scanned = yield* Deferred.make<true>();
        const received = yield* Ref.make<readonly NodeApiObservationFrame[]>(
          [],
        );
        yield* Ref.set(fixture.beforePage, (cursor) =>
          cursor === "8"
            ? Deferred.succeed(scanned, true).pipe(Effect.asVoid)
            : Effect.void,
        );
        const reading = yield* readFrames(fixture.origin, {
          afterCursor: snapshot.checkpoint.cursor,
          count: 1,
          onFrame: (frame) =>
            Ref.update(received, (frames) => [...frames, frame]),
        }).pipe(Effect.forkChild);
        yield* Deferred.await(scanned);
        yield* TestClock.adjust(NODE_API_OBSERVATION_HEARTBEAT_MS - 1);
        expect(yield* Ref.get(received)).toEqual([]);
        expect(yield* Ref.get(fixture.reads)).toEqual([
          { afterCursor: "0", cursors: ["1", "2", "3", "4"], limit: 4 },
          { afterCursor: "4", cursors: ["5", "6", "7", "8"], limit: 4 },
          { afterCursor: "8", cursors: [], limit: 4 },
        ]);
        yield* TestClock.adjust(1);
        const frames = yield* Fiber.join(reading);
        const heartbeat = frames[0];
        if (heartbeat?.kind !== "heartbeat")
          throw new Error("Expected a heartbeat checkpoint.");
        expectIdentity(frames);
        expect(heartbeat).toMatchObject({
          checkpoint: {
            ...snapshot.checkpoint,
            cursor: expect.any(String),
            eventCursor: "8",
          },
          data: {},
          sequence: "1",
          terminal: false,
        });
        expect(heartbeat.checkpoint.cursor).not.toBe(
          snapshot.checkpoint.cursor,
        );
        // The peer has closed; temporarily permit writer FK reads for seeding.
        yield* Effect.sync(() => {
          fixture.database.setAuthorizer(() => constants.SQLITE_OK);
        });
        yield* appendEvents(fixture.database, [
          "session_one",
          "session_other",
          "session_one",
        ]).pipe(Effect.ensuring(denyPrivateReads(fixture.database)));
        yield* Ref.set(fixture.beforePage, () => Effect.void);
        yield* Ref.set(fixture.reads, []);
        const resumed = requireEvents(
          yield* readFrames(fixture.origin, {
            afterCursor: heartbeat.checkpoint.cursor,
            count: 1,
          }),
        );
        expectIdentity(resumed);
        expect(resumed[0]).toMatchObject({
          checkpoint: { eventCursor: "11" },
          data: {
            records: [
              {
                aggregateId: "session_one",
                aggregateRevision: "1",
                eventCursor: "9",
              },
              {
                aggregateId: "session_one",
                aggregateRevision: "2",
                eventCursor: "11",
              },
            ],
          },
        });
        expect(resumed[0]?.streamId).not.toBe(heartbeat.streamId);
        expect((yield* Ref.get(fixture.reads))[0]).toEqual({
          afterCursor: "8",
          cursors: ["9", "10", "11"],
          limit: 4,
        });
      }).pipe(
        Effect.raceFirst(
          TestClock.withLive(Effect.sleep("3 seconds")).pipe(
            Effect.andThen(
              Effect.fail(
                new Error("Filtered heartbeat resume fixture timed out."),
              ),
            ),
          ),
        ),
      ),
    ));

  it.each([false, true])(
    "retains published progress rather than filtered scan progress (heartbeat=%s)",
    (publishHeartbeat) =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const snapshot = requireSnapshot(
            yield* readFrames(fixture.origin, { count: 1 }),
          );
          yield* appendEvents(fixture.database, repeated(8, "session_other"));
          yield* denyPrivateReads(fixture.database);
          yield* Ref.set(fixture.reads, []);
          const scanned = yield* Deferred.make<true>();
          const heartbeatReceived =
            yield* Deferred.make<NodeApiObservationFrame>();
          const continueRead = yield* Deferred.make<true>();
          const headReads = yield* Ref.make(0);
          const saturated = Effect.fail(
            makeNodeRuntimeError(
              "saturated",
              "Fixture scan unavailable.",
              true,
            ),
          );
          yield* Ref.set(fixture.beforePage, (cursor) => {
            if (cursor === "12") return saturated;
            if (cursor !== "8") return Effect.void;
            if (!publishHeartbeat) return saturated;
            return Ref.updateAndGet(headReads, (count) => count + 1).pipe(
              Effect.flatMap((count) =>
                count === 1
                  ? Deferred.succeed(scanned, true).pipe(Effect.asVoid)
                  : Deferred.await(continueRead).pipe(Effect.asVoid),
              ),
            );
          });
          const reading = yield* readFrames(fixture.origin, {
            afterCursor: snapshot.checkpoint.cursor,
            count: publishHeartbeat ? 2 : 1,
            onFrame: (frame) =>
              frame.kind === "heartbeat"
                ? Deferred.succeed(heartbeatReceived, frame).pipe(Effect.asVoid)
                : Effect.void,
          }).pipe(Effect.forkChild);
          if (publishHeartbeat) {
            yield* Deferred.await(scanned);
            yield* TestClock.adjust(NODE_API_OBSERVATION_HEARTBEAT_MS);
            yield* Deferred.await(heartbeatReceived);
            // Gate the next read until seeding adds more filtered rows.
            yield* Effect.sync(() => {
              fixture.database.setAuthorizer(() => constants.SQLITE_OK);
            });
            yield* appendEvents(
              fixture.database,
              repeated(4, "session_other"),
            ).pipe(Effect.ensuring(denyPrivateReads(fixture.database)));
            yield* Deferred.succeed(continueRead, true);
          }
          const frames = yield* Fiber.join(reading);
          expect(frames.map((frame) => frame.kind)).toEqual(
            publishHeartbeat ? ["heartbeat", "gap"] : ["gap"],
          );
          expectIdentity(frames);
          const published = publishHeartbeat
            ? yield* Deferred.await(heartbeatReceived)
            : snapshot;
          if (published.kind !== "heartbeat" && published.kind !== "snapshot")
            throw new Error("Expected a published checkpoint.");
          expect(published.checkpoint.eventCursor).toBe(
            publishHeartbeat ? "8" : "0",
          );
          expect(frames.at(-1)).toMatchObject({
            checkpoint: published.checkpoint,
            data: {
              headEventCursor: publishHeartbeat ? "12" : "8",
              oldestAvailableEventCursor: "1",
              reason: "backpressure",
              recovery: "resubscribe-without-cursor",
            },
            kind: "gap",
            sequence: publishHeartbeat ? "2" : "1",
            terminal: true,
          });
          expect(yield* Ref.get(fixture.reads)).toEqual([
            { afterCursor: "0", cursors: ["1", "2", "3", "4"], limit: 4 },
            { afterCursor: "4", cursors: ["5", "6", "7", "8"], limit: 4 },
            ...(publishHeartbeat
              ? [
                  { afterCursor: "8", cursors: [], limit: 4 },
                  {
                    afterCursor: "8",
                    cursors: ["9", "10", "11", "12"],
                    limit: 4,
                  },
                ]
              : []),
          ]);
        }).pipe(
          Effect.raceFirst(
            TestClock.withLive(Effect.sleep("3 seconds")).pipe(
              Effect.andThen(
                Effect.fail(
                  new Error("Filtered heartbeat recovery fixture timed out."),
                ),
              ),
            ),
          ),
        ),
      ),
  );
});

describe.each([
  {
    column: "event_type",
    invalid: "private malformed metadata",
    repaired: "session.updated",
  },
  {
    column: "recorded_at",
    invalid: "private malformed metadata".padEnd(65, "x"),
    repaired: recordedAt,
  },
] as const)(
  "Node API invalid SQLite $column metadata",
  ({ column, invalid, repaired }) => {
    it.each([
      { badCursor: 4, filtered: false },
      { badCursor: 4, filtered: true },
      { badCursor: 8, filtered: false },
      { badCursor: 8, filtered: true },
    ])(
      "withholds the entire page at $badCursor and recovers (filtered=$filtered)",
      ({ badCursor, filtered }) =>
        withFixture((fixture) =>
          Effect.gen(function* () {
            const snapshot = requireSnapshot(
              yield* readFrames(fixture.origin, { count: 1 }),
            );
            yield* appendEvents(
              fixture.database,
              Array.from({ length: 8 }, (_, index) =>
                filtered && index + 1 === badCursor
                  ? "session_other"
                  : "session_one",
              ),
            );
            const update = (value: string) =>
              Effect.sync(() => {
                expect(
                  fixture.database
                    .prepare(
                      `UPDATE domain_events SET ${column} = ? WHERE global_sequence = ?`,
                    )
                    .run(value, BigInt(badCursor)).changes,
                ).toBe(1);
              });
            yield* update(invalid);
            yield* denyPrivateReads(fixture.database);
            yield* Ref.set(fixture.reads, []);
            const attempted = yield* Ref.make<readonly string[]>([]);
            yield* Ref.set(fixture.beforePage, (cursor) =>
              Ref.update(attempted, (values) => [...values, cursor]),
            );
            const frames = yield* readFrames(fixture.origin, {
              afterCursor: snapshot.checkpoint.cursor,
              count: 2,
            });
            expectIdentity(frames);
            expect(frames.map((frame) => frame.kind)).toEqual(
              badCursor === 4 ? ["error"] : ["event", "error"],
            );
            const terminal = frames.at(-1);
            expect(terminal).toMatchObject({
              data: {
                error: {
                  code: "storage_failed",
                  message:
                    "The Maia project workspace store could not be read.",
                  retryable: false,
                },
              },
              kind: "error",
              sequence: badCursor === 4 ? "1" : "2",
              terminal: true,
            });
            expect(terminal).not.toHaveProperty("checkpoint");
            expect(JSON.stringify(frames)).not.toContain(invalid);
            expect(JSON.stringify(frames)).not.toContain(token);
            expect(yield* Ref.get(attempted)).toEqual(
              badCursor === 4 ? ["0"] : ["0", "4"],
            );
            expect(yield* Ref.get(fixture.reads)).toEqual(
              badCursor === 4
                ? []
                : [
                    {
                      afterCursor: "0",
                      cursors: ["1", "2", "3", "4"],
                      limit: 4,
                    },
                  ],
            );
            const prior = requireEvents(frames.slice(0, -1));
            const checkpoint = prior.at(-1)?.checkpoint ?? snapshot.checkpoint;
            expect(checkpoint.eventCursor).toBe(badCursor === 4 ? "0" : "4");
            // Repair fixture metadata after peer closure; do not replace its signed cursor.
            yield* update(repaired);
            yield* Ref.set(fixture.reads, []);
            const resumed = requireEvents(
              yield* readFrames(fixture.origin, {
                afterCursor: checkpoint.cursor,
                count: badCursor === 4 ? 2 : 1,
              }),
            );
            expectIdentity(resumed);
            expect(resumed[0]?.streamId).not.toBe(frames[0]?.streamId);
            expect(
              resumed.map((frame) => frame.checkpoint.eventCursor),
            ).toEqual(badCursor === 4 ? ["4", "8"] : ["8"]);
            const records = [...prior, ...resumed].flatMap(
              (frame) => frame.data.records,
            );
            expect(records.map((record) => record.eventCursor)).toEqual(
              Array.from({ length: 8 }, (_, index) => index + 1)
                .filter((cursor) => !filtered || cursor !== badCursor)
                .map(String),
            );
            expect(
              records.every((record) => record.aggregateId === "session_one"),
            ).toBe(true);
            expect(records.map((record) => record.aggregateRevision)).toEqual(
              Array.from({ length: filtered ? 7 : 8 }, (_, index) =>
                String(index + 1),
              ),
            );
            expect((yield* Ref.get(fixture.reads))[0]?.afterCursor).toBe(
              checkpoint.eventCursor,
            );
          }).pipe(
            Effect.raceFirst(
              TestClock.withLive(Effect.sleep("3 seconds")).pipe(
                Effect.andThen(
                  Effect.fail(
                    new Error("Invalid metadata recovery fixture timed out."),
                  ),
                ),
              ),
            ),
          ),
        ),
    );
  },
);

describe("Node API retained-extrema limitations through the SDK", () => {
  it("publishes retained metadata across an interior hole without inventing a gap", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const snapshot = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        yield* appendEvents(fixture.database, repeated(5));
        yield* Effect.sync(() => {
          fixture.database
            .prepare("DELETE FROM domain_events WHERE global_sequence = ?")
            .run(3n);
        });
        yield* denyPrivateReads(fixture.database);
        yield* Ref.set(fixture.reads, []);
        const scanned = yield* Deferred.make<true>();
        yield* Ref.set(fixture.beforePage, (cursor) =>
          cursor === "5"
            ? Deferred.succeed(scanned, true).pipe(Effect.asVoid)
            : Effect.void,
        );
        const reading = yield* readFrames(fixture.origin, {
          afterCursor: snapshot.checkpoint.cursor,
          count: 2,
        }).pipe(Effect.forkChild);
        yield* Deferred.await(scanned);
        yield* TestClock.adjust(NODE_API_OBSERVATION_HEARTBEAT_MS);
        const frames = yield* Fiber.join(reading);
        expectIdentity(frames);
        expect(frames.map((frame) => frame.kind)).toEqual([
          "event",
          "heartbeat",
        ]);
        const event = requireEvents(frames.slice(0, 1))[0];
        if (event === undefined)
          throw new Error("Missing interior-hole event page.");
        expect(
          event.data.records.map((record) => ({
            eventCursor: record.eventCursor,
            revision: record.aggregateRevision,
          })),
        ).toEqual(
          ["1", "2", "4", "5"].map((cursor) => ({
            eventCursor: cursor,
            revision: cursor,
          })),
        );
        expect(event.checkpoint.eventCursor).toBe("5");
        expect(frames[1]).toMatchObject({
          checkpoint: event.checkpoint,
          sequence: "2",
          terminal: false,
        });
        expect((yield* Ref.get(fixture.reads))[0]).toEqual({
          afterCursor: "0",
          cursors: ["1", "2", "4", "5"],
          limit: 4,
        });
        expect(JSON.stringify(frames)).not.toContain("private_replay_content");
        const current = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        expect(current).toMatchObject({
          checkpoint: { eventCursor: "5" },
          data: { aggregates: [{ aggregateId: "session_one", revision: "5" }] },
        });
      }).pipe(
        Effect.raceFirst(
          TestClock.withLive(Effect.sleep("3 seconds")).pipe(
            Effect.andThen(
              Effect.fail(new Error("Interior-hole fixture timed out.")),
            ),
          ),
        ),
      ),
    ));

  it("distinguishes nonzero reset from origin-zero admission after complete fixture pruning", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const origin = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        yield* appendEvents(fixture.database, repeated(3));
        const prior = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        expect(prior.checkpoint.eventCursor).toBe("3");
        yield* prunePrefix(fixture.database, 3n);
        yield* denyPrivateReads(fixture.database);
        yield* Ref.set(fixture.reads, []);
        const reset = yield* readFrames(fixture.origin, {
          afterCursor: prior.checkpoint.cursor,
          count: 2,
        });
        expect(reset).toHaveLength(1);
        expect(reset[0]).toMatchObject({
          correlationId: "observation_sqlite_replay",
          data: {
            current: { instanceId },
            reason: "cursor_invalid",
            recovery: "reauthenticate-and-resnapshot",
          },
          kind: "reset",
          sequence: "0",
          terminal: true,
        });
        expect(reset[0]).not.toHaveProperty("checkpoint");
        expect(yield* Ref.get(fixture.reads)).toEqual([]);
        const current = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        // Pruning leaves the revision ledger intact while the retained head returns to zero.
        expect(current.checkpoint).toEqual(origin.checkpoint);
        expect(current.data).toEqual(prior.data);
        expect(current.data.aggregates).toMatchObject([
          { aggregateId: "session_one", revision: "3" },
        ]);
        yield* Ref.set(fixture.reads, []);
        const scanned = yield* Deferred.make<true>();
        yield* Ref.set(fixture.beforePage, () =>
          Deferred.succeed(scanned, true).pipe(Effect.asVoid),
        );
        const received = yield* Ref.make<readonly NodeApiObservationFrame[]>(
          [],
        );
        const reading = yield* readFrames(fixture.origin, {
          afterCursor: origin.checkpoint.cursor,
          count: 1,
          onFrame: (frame) =>
            Ref.update(received, (frames) => [...frames, frame]),
        }).pipe(Effect.forkChild);
        yield* Deferred.await(scanned);
        yield* TestClock.adjust(NODE_API_OBSERVATION_HEARTBEAT_MS - 1);
        expect(yield* Ref.get(received)).toEqual([]);
        yield* TestClock.adjust(1);
        const frames = yield* Fiber.join(reading);
        expectIdentity(frames);
        expect(frames).toHaveLength(1);
        expect(frames[0]).toMatchObject({
          checkpoint: origin.checkpoint,
          data: {},
          kind: "heartbeat",
          sequence: "1",
          terminal: false,
        });
        const pages = yield* Ref.get(fixture.reads);
        expect(pages.length).toBeGreaterThan(0);
        // The next empty poll can precede client-close cleanup; it adds no progress.
        pages.forEach((page) => {
          expect(page).toEqual({ afterCursor: "0", cursors: [], limit: 4 });
        });
        expect(JSON.stringify([...reset, ...frames])).not.toContain(
          "private_replay_content",
        );
      }).pipe(
        Effect.raceFirst(
          TestClock.withLive(Effect.sleep("3 seconds")).pipe(
            Effect.andThen(
              Effect.fail(new Error("Fully-pruned cursor fixture timed out.")),
            ),
          ),
        ),
      ),
    ));
});

describe("Node API real-SQLite replay through the SDK", () => {
  it.each([
    {
      after: "0",
      filtered: false,
      head: "9",
      kinds: ["error"],
      label: "after resume admission",
      prune: 2n,
    },
    {
      after: "4",
      filtered: false,
      head: "9",
      kinds: ["event", "error"],
      label: "between pages",
      prune: 6n,
    },
    {
      after: "4",
      filtered: true,
      head: "9",
      kinds: ["error"],
      label: "after a filtered page",
      prune: 6n,
    },
    {
      after: "4",
      filtered: false,
      head: "0",
      kinds: ["event", "error"],
      label: "when all retained rows disappear",
      prune: 9n,
    },
  ] as const)(
    "fails closed when retention overtakes the cursor $label",
    ({ after, filtered, head, kinds, prune }) =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const snapshot = requireSnapshot(
            yield* readFrames(fixture.origin, { count: 1 }),
          );
          yield* appendEvents(fixture.database, [
            ...repeated(4, filtered ? "session_other" : "session_one"),
            ...repeated(5),
          ]);
          yield* denyPrivateReads(fixture.database);
          yield* Ref.set(fixture.reads, []);
          yield* Ref.set(fixture.beforePage, (cursor) =>
            cursor === after
              ? prunePrefix(fixture.database, prune)
              : Effect.void,
          );
          const frames = yield* readFrames(fixture.origin, {
            afterCursor: snapshot.checkpoint.cursor,
            count: 2,
          });
          expect(frames.map((frame) => frame.kind)).toEqual(kinds);
          if (frames.length === 2)
            expect(frames[0]).toMatchObject({
              checkpoint: { eventCursor: "4" },
              sequence: "1",
            });
          expect(frames.at(-1)).toMatchObject({
            correlationId: "observation_sqlite_replay",
            data: { error: { code: "storage_failed", retryable: true } },
            sequence: String(frames.length),
            terminal: true,
          });
          expect(
            (yield* Ref.get(fixture.reads)).filter(
              (page) => page.cursors.length > 0,
            ),
          ).toEqual(
            after === "0"
              ? []
              : [{ afterCursor: "0", cursors: ["1", "2", "3", "4"], limit: 4 }],
          );
          expect(JSON.stringify(frames)).not.toContain(
            "private_replay_content",
          );
          yield* Ref.set(fixture.beforePage, () => Effect.void);
          expect(
            requireSnapshot(yield* readFrames(fixture.origin, { count: 1 }))
              .checkpoint.eventCursor,
          ).toBe(head);
        }),
      ),
  );

  it("continues when pruning removes only the already-read prefix", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const snapshot = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        yield* appendEvents(fixture.database, repeated(9));
        yield* denyPrivateReads(fixture.database);
        yield* Ref.set(fixture.beforePage, (cursor) =>
          cursor === "4" ? prunePrefix(fixture.database, 4n) : Effect.void,
        );
        const frames = requireEvents(
          yield* readFrames(fixture.origin, {
            afterCursor: snapshot.checkpoint.cursor,
            count: 3,
          }),
        );
        expectIdentity(frames);
        expect(
          frames.flatMap((frame) =>
            frame.data.records.map((record) => record.eventCursor),
          ),
        ).toEqual(Array.from({ length: 9 }, (_, index) => String(index + 1)));
      }),
    ));

  it("scans wholly filtered pages and replays every matching record in order", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const snapshot = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        expect(snapshot).toMatchObject({
          checkpoint: { eventCursor: "0" },
          data: { aggregates: [{ aggregateId: "session_one", revision: "0" }] },
        });
        yield* appendEvents(fixture.database, [
          ...repeated(4, "session_other"),
          "session_one",
          "session_other",
          "session_one",
          "session_other",
          ...repeated(4, "session_other"),
          ...repeated(5),
        ]);
        yield* denyPrivateReads(fixture.database);
        yield* Ref.set(fixture.reads, []);
        const frames = requireEvents(
          yield* readFrames(fixture.origin, {
            afterCursor: snapshot.checkpoint.cursor,
            count: 3,
          }),
        );
        expectIdentity(frames);
        expect(frames.map((frame) => frame.checkpoint.eventCursor)).toEqual([
          "8",
          "16",
          "17",
        ]);
        expect(
          frames.flatMap((frame) =>
            frame.data.records.map((record) => record.eventCursor),
          ),
        ).toEqual(["5", "7", "13", "14", "15", "16", "17"]);
        expect(
          frames.every((frame) =>
            frame.data.records.every(
              (record) => record.aggregateId === "session_one",
            ),
          ),
        ).toBe(true);
        expect(
          (yield* Ref.get(fixture.reads)).filter(
            (page) => page.cursors.length > 0,
          ),
        ).toEqual([
          { afterCursor: "0", cursors: ["1", "2", "3", "4"], limit: 4 },
          { afterCursor: "4", cursors: ["5", "6", "7", "8"], limit: 4 },
          { afterCursor: "8", cursors: ["9", "10", "11", "12"], limit: 4 },
          { afterCursor: "12", cursors: ["13", "14", "15", "16"], limit: 4 },
          { afterCursor: "16", cursors: ["17"], limit: 4 },
        ]);
      }),
    ));

  it.each(["node", "aggregate"] as const)(
    "reconnects from a received %s checkpoint without omissions or duplicates",
    (kind) =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const selected = kind === "node" ? [{ instanceId, kind }] : scopes;
          const snapshot = requireSnapshot(
            yield* readFrames(fixture.origin, { count: 1, scopes: selected }),
          );
          yield* appendEvents(fixture.database, repeated(19));
          yield* denyPrivateReads(fixture.database);
          const first = requireEvents(
            yield* readFrames(fixture.origin, {
              afterCursor: snapshot.checkpoint.cursor,
              count: 2,
              scopes: selected,
            }),
          );
          const checkpoint = first.at(-1)?.checkpoint;
          if (checkpoint === undefined)
            throw new Error("Expected a received checkpoint.");
          expect(checkpoint.eventCursor).toBe("8");
          const resumed = requireEvents(
            yield* readFrames(fixture.origin, {
              afterCursor: checkpoint.cursor,
              count: 3,
              scopes: selected,
            }),
          );
          expectIdentity(first);
          expectIdentity(resumed);
          expect(resumed[0]?.streamId).not.toBe(first[0]?.streamId);
          expect(resumed.map((frame) => frame.checkpoint.eventCursor)).toEqual([
            "12",
            "16",
            "19",
          ]);
          expect(
            [...first, ...resumed].flatMap((frame) =>
              frame.data.records.map((record) => record.eventCursor),
            ),
          ).toEqual(
            Array.from({ length: 19 }, (_, index) => String(index + 1)),
          );
        }),
      ),
  );

  it("preserves actual signed bigint checkpoints across pages at the SQLite ceiling", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        yield* appendEvents(fixture.database, repeated(1));
        const base = MAX_SIGNED_SQLITE_INTEGER - 10n;
        yield* Effect.sync(() => {
          fixture.database
            .prepare(
              "UPDATE sqlite_sequence SET seq = ? WHERE name = 'domain_events'",
            )
            .run(base - 1n);
        });
        yield* appendEvents(fixture.database, repeated(1));
        const snapshot = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        expect(snapshot.checkpoint.eventCursor).toBe(base.toString());
        yield* appendEvents(fixture.database, repeated(10));
        yield* denyPrivateReads(fixture.database);
        const frames = requireEvents(
          yield* readFrames(fixture.origin, {
            afterCursor: snapshot.checkpoint.cursor,
            count: 3,
          }),
        );
        expectIdentity(frames);
        expect(frames.map((frame) => frame.checkpoint.eventCursor)).toEqual(
          [base + 4n, base + 8n, base + 10n].map(String),
        );
        expect(
          frames.flatMap((frame) =>
            frame.data.records.map((record) => record.eventCursor),
          ),
        ).toEqual(
          Array.from({ length: 10 }, (_, index) =>
            (base + BigInt(index + 1)).toString(),
          ),
        );
        expect(frames.at(-1)?.data.records.at(-1)?.aggregateRevision).toBe(
          "12",
        );
      }),
    ));

  it("replays from the exact retained predecessor using an unmodified server cursor", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        yield* appendEvents(fixture.database, repeated(3));
        const snapshot = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        yield* appendEvents(fixture.database, repeated(6));
        yield* prunePrefix(fixture.database, 3n);
        yield* denyPrivateReads(fixture.database);
        const frames = requireEvents(
          yield* readFrames(fixture.origin, {
            afterCursor: snapshot.checkpoint.cursor,
            count: 2,
          }),
        );
        expectIdentity(frames);
        expect(
          frames.flatMap((frame) =>
            frame.data.records.map((record) => record.eventCursor),
          ),
        ).toEqual(["4", "5", "6", "7", "8", "9"]);
      }),
    ));

  it("delivers actual retained bounds then recovers through a fresh snapshot and replay", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        yield* appendEvents(fixture.database, repeated(3));
        const snapshot = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        yield* appendEvents(fixture.database, repeated(6));
        yield* prunePrefix(fixture.database, 5n);
        yield* denyPrivateReads(fixture.database);
        yield* Ref.set(fixture.reads, []);
        const frames = yield* readFrames(fixture.origin, {
          afterCursor: snapshot.checkpoint.cursor,
          count: 1,
        });
        expect(frames).toHaveLength(1);
        expect(frames[0]).toMatchObject({
          checkpoint: snapshot.checkpoint,
          correlationId: "observation_sqlite_replay",
          data: {
            headEventCursor: "9",
            oldestAvailableEventCursor: "6",
            reason: "cursor_expired",
            recovery: "resubscribe-without-cursor",
          },
          kind: "gap",
          sequence: "0",
          terminal: true,
        });
        expect(yield* Ref.get(fixture.reads)).toEqual([]);
        const fresh = requireSnapshot(
          yield* readFrames(fixture.origin, { count: 1 }),
        );
        expect(fresh).toMatchObject({
          checkpoint: { eventCursor: "9" },
          data: { aggregates: [{ aggregateId: "session_one", revision: "9" }] },
        });
        // After peer closure, allow writer FK reads during test seeding.
        yield* Effect.sync(() => {
          fixture.database.setAuthorizer(() => constants.SQLITE_OK);
        });
        yield* appendEvents(fixture.database, repeated(1)).pipe(
          Effect.ensuring(denyPrivateReads(fixture.database)),
        );
        const resumed = requireEvents(
          yield* readFrames(fixture.origin, {
            afterCursor: fresh.checkpoint.cursor,
            count: 1,
          }),
        );
        expectIdentity(resumed);
        expect(resumed[0]?.data.records).toMatchObject([
          { aggregateRevision: "10", eventCursor: "10" },
        ]);
      }),
    ));
});
