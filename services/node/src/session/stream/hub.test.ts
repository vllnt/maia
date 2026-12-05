import { it as effectIt } from "@effect/vitest";
import type { SessionStreamRecord } from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import type { SessionStreamDatabaseOperations } from "./database-operations.js";
import { makeSessionStreamHub, type SessionStreamIngest } from "./hub.js";
import {
  appendSessionStreamRecords,
  listSessionStreamRecords,
} from "./storage.js";
import { makeStreamTestStore, streamRecord } from "./testing/fixture.js";

const SESSION = "session_stream";
const message = (text: string) =>
  ({ kind: "message", role: "assistant", text }) as const;

type CountingStore = SessionStreamDatabaseOperations & {
  readonly commits: number[];
  failNext: number;
};

/** The real store; it counts commits and can refuse the next ones. */
const countingStore = (
  store: SessionStreamDatabaseOperations,
): CountingStore => {
  const counting: CountingStore = {
    ...store,
    appendSessionStreamRecords: (records) => {
      if (counting.failNext > 0) {
        counting.failNext -= 1;
        return Effect.fail<NodeRuntimeError>(
          makeNodeRuntimeError("storage_failed", "Injected store failure."),
        );
      }
      counting.commits.push(records.length);
      return store.appendSessionStreamRecords(records);
    },
    commits: [],
    failNext: 0,
  };
  return counting;
};

const setup = (epoch = "instance_live") =>
  Effect.gen(function* () {
    const { database, store } = makeStreamTestStore([SESSION]);
    const counted = countingStore(store);
    const hub = yield* makeSessionStreamHub({ epoch, store: counted });
    return { counted, database, hub };
  });

const stored = (database: Parameters<typeof listSessionStreamRecords>[0]) =>
  listSessionStreamRecords(database, {
    afterSequence: 0,
    limit: 10_000,
    sessionId: SESSION,
    throughSequence: Number.MAX_SAFE_INTEGER,
  });

const streamTurn = (ingest: SessionStreamIngest, deltas: readonly string[]) => {
  ingest.turnStarted("turn_01");
  ingest.items.itemStarted({ item: message(""), key: "msg" });
  deltas.forEach((text) => {
    ingest.items.itemDelta({ key: "msg", text });
  });
};

const types = (records: readonly SessionStreamRecord[]) =>
  records.map((record) => `${String(record.sequence)}:${record.type}`);

describe("Session stream hub", () => {
  effectIt.effect(
    "publishes a burst's first records at once, coalesces the next 33 ms, commits durable ones in one batch and publishes at once again after a quiet period",
    () =>
      Effect.gen(function* () {
        const { counted, database, hub } = yield* setup();
        const attachment = yield* hub.attach(SESSION);
        const ingest = yield* hub.openIngest(SESSION);
        streamTurn(ingest, ["Hel", "lo"]);
        const first = yield* Effect.forkChild(attachment.take);
        yield* TestClock.adjust("0 millis");
        expect(first.pollUnsafe()).toBeDefined();
        expect(types(yield* Fiber.join(first))).toEqual([
          "1:turn.started",
          "2:item.started",
          "3:item.delta",
        ]);
        ingest.items.itemDelta({ key: "msg", text: " the" });
        ingest.items.itemDelta({ key: "msg", text: "re" });
        const waiting = yield* Effect.forkChild(attachment.take);
        yield* TestClock.adjust("32 millis");
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        expect(yield* Fiber.join(waiting)).toMatchObject([
          { delta: " there", sequence: 4, type: "item.delta" },
        ]);
        expect(stored(database)).toEqual([]);
        yield* TestClock.adjust("400 millis");
        expect(types(stored(database))).toEqual([
          "1:turn.started",
          "2:item.started",
        ]);
        expect(counted.commits).toEqual([2]);
        ingest.items.itemDelta({ key: "msg", text: "!" });
        const later = yield* Effect.forkChild(attachment.take);
        yield* TestClock.adjust("0 millis");
        expect(later.pollUnsafe()).toBeDefined();
        expect(yield* Fiber.join(later)).toMatchObject([
          { delta: "!", sequence: 5, type: "item.delta" },
        ]);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "lets a late viewer catch up from records still pending and synchronize the open text",
    () =>
      Effect.gen(function* () {
        const { hub } = yield* setup();
        const ingest = yield* hub.openIngest(SESSION);
        streamTurn(ingest, ["partial"]);
        yield* TestClock.adjust("33 millis");
        const late = yield* hub.attach(SESSION);
        expect(late.position).toEqual({
          openItems: [
            {
              itemId: "item_2",
              kind: "message",
              sequence: 3,
              text: "partial",
              turnId: "turn_01",
            },
          ],
          sequence: 3,
        });
        const replay = yield* late.catchUp(0);
        expect(replay.mode).toBe("replay");
        expect(types(replay.records)).toEqual([
          "1:turn.started",
          "2:item.started",
        ]);
        ingest.items.itemDelta({ key: "msg", text: " answer" });
        yield* TestClock.adjust("33 millis");
        expect(yield* late.take).toMatchObject([
          { delta: " answer", sequence: 4, type: "item.delta" },
        ]);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "replays a reattach from its cursor without loss or duplicates",
    () =>
      Effect.gen(function* () {
        const { hub } = yield* setup();
        const ingest = yield* hub.openIngest(SESSION);
        const first = yield* Effect.scoped(
          Effect.gen(function* () {
            const attachment = yield* hub.attach(SESSION);
            streamTurn(ingest, ["a"]);
            yield* TestClock.adjust("33 millis");
            return yield* attachment.take;
          }),
        );
        ingest.items.itemCompleted({
          item: message("ab"),
          key: "msg",
          status: "completed",
        });
        ingest.turnCompleted("completed");
        yield* TestClock.adjust("33 millis");
        const cursor = first.at(-1)?.sequence ?? 0;
        const again = yield* hub.attach(SESSION);
        const replay = yield* again.catchUp(cursor);
        expect(types([...first, ...replay.records])).toEqual([
          "1:turn.started",
          "2:item.started",
          "3:item.delta",
          "4:item.completed",
          "5:turn.completed",
        ]);
        expect(again.position).toEqual({ openItems: [], sequence: 5 });
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "answers a gap past the replay bounds with a snapshot that keeps open item starts",
    () =>
      Effect.gen(function* () {
        const { database, hub } = yield* setup();
        appendSessionStreamRecords(
          database,
          Array.from({ length: 1100 }, (_, index) =>
            streamRecord(index + 1, {
              status: "completed",
              turnId: `turn_${String(index)}`,
              type: "turn.completed",
            }),
          ),
        );
        const viewer = yield* hub.attach(SESSION);
        const caught = yield* viewer.catchUp(0);
        expect(caught.mode).toBe("snapshot");
        expect(caught.records).toHaveLength(1000);
        expect(caught.records[0]?.sequence).toBe(101);
        expect((yield* viewer.catchUp()).mode).toBe("snapshot");
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "fails a stalled attachment's queue while another viewer receives every record",
    () =>
      Effect.gen(function* () {
        const { hub } = yield* setup();
        const slow = yield* hub.attach(SESSION);
        const fast = yield* hub.attach(SESSION);
        const ingest = yield* hub.openIngest(SESSION);
        ingest.turnStarted("turn_01");
        const received: SessionStreamRecord[] = [];
        yield* Effect.forEach(
          Array.from({ length: 300 }, (_, index) => index),
          (index) =>
            Effect.gen(function* () {
              ingest.items.itemStarted({
                item: message(String(index)),
                key: `item${String(index)}`,
              });
              ingest.items.itemCompleted({
                item: message(String(index)),
                key: `item${String(index)}`,
                status: "completed",
              });
              yield* TestClock.adjust("33 millis");
              received.push(...(yield* fast.take));
            }),
          { discard: true },
        );
        const drained = yield* Effect.result(Effect.forever(slow.take));
        expect(drained._tag).toBe("Failure");
        expect(
          drained._tag === "Failure" ? drained.failure._tag : undefined,
        ).toBe("SessionAttachOverflow");
        expect(received.map((record) => record.sequence)).toEqual(
          Array.from({ length: 601 }, (_, index) => index + 1),
        );
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "continues the owner sequence when a Session's runtime reopens in the same epoch",
    () =>
      Effect.gen(function* () {
        const { hub } = yield* setup();
        yield* Effect.scoped(
          Effect.gen(function* () {
            const ingest = yield* hub.openIngest(SESSION);
            streamTurn(ingest, ["a"]);
          }),
        );
        yield* TestClock.adjust("1 second");
        const viewer = yield* hub.attach(SESSION);
        expect(viewer.position.sequence).toBe(5);
        const ingest = yield* hub.openIngest(SESSION);
        ingest.turnStarted("turn_02");
        yield* TestClock.adjust("33 millis");
        expect(yield* viewer.take).toMatchObject([
          { sequence: 6, type: "turn.started" },
        ]);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "keeps records pending through a store failure and commits them on retry",
    () =>
      Effect.gen(function* () {
        const { counted, database, hub } = yield* setup();
        // The batch, the Session's batch and its one record all fail: the
        // store is down, so the record stays pending and the retry backs off.
        counted.failNext = 3;
        const ingest = yield* hub.openIngest(SESSION);
        ingest.turnStarted("turn_01");
        yield* TestClock.adjust("433 millis");
        expect(stored(database)).toEqual([]);
        yield* TestClock.adjust("400 millis");
        expect(stored(database)).toEqual([]);
        yield* TestClock.adjust("400 millis");
        expect(types(stored(database))).toEqual(["1:turn.started"]);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "settles a crashed epoch's open turn before the next epoch streams",
    () =>
      Effect.gen(function* () {
        const { database, store } = makeStreamTestStore([SESSION]);
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* store.appendSessionStreamRecords([
              streamRecord(1, { turnId: "turn_01", type: "turn.started" }),
            ]);
          }),
        );
        const hub = yield* makeSessionStreamHub({
          epoch: "instance_next",
          store,
        });
        const viewer = yield* hub.attach(SESSION);
        expect(viewer.position.sequence).toBe(2);
        expect(types(stored(database))).toEqual([
          "1:turn.started",
          "2:turn.completed",
        ]);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "continues after a retired entry's sequence even when the store head lags",
    () =>
      Effect.gen(function* () {
        const { database, store } = makeStreamTestStore([SESSION]);
        const gate = yield* Deferred.make<boolean>();
        const reads = { count: 0 };
        // The first head read waits while another entry opens and retires.
        const gated: SessionStreamDatabaseOperations = {
          ...store,
          readSessionStreamHead: (sessionId) => {
            reads.count += 1;
            return reads.count === 1
              ? Deferred.await(gate).pipe(Effect.as(0))
              : store.readSessionStreamHead(sessionId);
          },
        };
        const hub = yield* makeSessionStreamHub({
          epoch: "instance_race",
          store: gated,
        });
        const late = yield* Effect.forkChild(
          Effect.scoped(
            hub
              .attach(SESSION)
              .pipe(Effect.map((viewer) => viewer.position.sequence)),
          ),
        );
        yield* Effect.yieldNow;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const ingest = yield* hub.openIngest(SESSION);
            streamTurn(ingest, ["a"]);
          }),
        );
        yield* TestClock.adjust("1 second");
        expect(types(stored(database))).toEqual([
          "1:turn.started",
          "2:item.started",
          "4:item.completed",
          "5:turn.completed",
        ]);
        yield* Deferred.succeed(gate, true);
        expect(yield* Fiber.join(late)).toBe(5);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "drops a record SQLite refuses and commits the rest, for every Session",
    () =>
      Effect.gen(function* () {
        const { database, store } = makeStreamTestStore([
          SESSION,
          "session_other",
        ]);
        const rejecting: SessionStreamDatabaseOperations = {
          ...store,
          appendSessionStreamRecords: (records) =>
            records.some(
              (record) => record.sessionId === SESSION && record.sequence === 2,
            )
              ? Effect.fail(
                  makeNodeRuntimeError(
                    "storage_conflict",
                    "Injected refused record.",
                  ),
                )
              : store.appendSessionStreamRecords(records),
        };
        const hub = yield* makeSessionStreamHub({
          epoch: "instance_poison",
          store: rejecting,
        });
        const poisoned = yield* hub.openIngest(SESSION);
        const other = yield* hub.openIngest("session_other");
        streamTurn(poisoned, []);
        poisoned.turnCompleted("completed");
        other.turnStarted("turn_other");
        yield* TestClock.adjust("433 millis");
        expect(types(stored(database))).toEqual([
          "1:turn.started",
          "3:item.completed",
          "4:turn.completed",
        ]);
        expect(
          listSessionStreamRecords(database, {
            afterSequence: 0,
            limit: 10,
            sessionId: "session_other",
            throughSequence: 10,
          }).map((record) => record.type),
        ).toEqual(["turn.started"]);
      }).pipe(Effect.scoped),
  );
});
