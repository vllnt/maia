import { it as effectIt } from "@effect/vitest";
import type { SessionStreamRecord } from "@maiaos/protocol";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import type { SessionStreamDatabaseOperations } from "./database-operations.js";
import { makeSessionStreamHub, type SessionStreamIngest } from "./hub.js";
import { listSessionStreamRecords } from "./storage.js";
import { makeStreamTestStore } from "./testing/fixture.js";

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
