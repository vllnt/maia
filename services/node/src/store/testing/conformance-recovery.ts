import { Deferred, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import type { StoreTransaction } from "../store.js";

import {
  acquire,
  type ConformanceCase,
  expectNothingCommitted,
  key,
  LEASE,
  onNewStore,
  readValue,
  type Store,
  TTL_MILLISECONDS,
  withStore,
} from "./conformance-harness.js";
import { fencedWrite } from "./conformance-leases.js";

/** Stages a write of each kind, signals `staged`, then waits forever. */
const stalledBody =
  (staged: Deferred.Deferred<boolean>) => (transaction: StoreTransaction) =>
    Effect.gen(function* () {
      yield* transaction.compareAndSet({
        expectedRevision: 0n,
        key: key("a"),
        value: "lost",
      });
      yield* transaction.nextSequence("owner");
      yield* transaction.acquireLease({
        holder: "writer",
        name: LEASE,
        ttlMilliseconds: TTL_MILLISECONDS,
      });
      yield* Deferred.succeed(staged, true);
      return yield* Effect.never;
    });

export const interruption: ConformanceCase = {
  name: "drops an interrupted transaction's writes and lets the next one commit",
  run: (harness) =>
    onNewStore(harness, (store) =>
      Effect.gen(function* () {
        const staged = yield* Deferred.make<boolean>();
        const stalled = yield* Effect.forkChild(
          store.transaction(stalledBody(staged)),
        );
        yield* Deferred.await(staged);
        yield* Fiber.interrupt(stalled);
        yield* expectNothingCommitted(store);
      }),
    ).pipe(Effect.asVoid),
};

/** Takes a sequence value, then writes the record from `expectedRevision`. */
const sequencedWrite = (store: Store, expectedRevision: bigint) =>
  store.transaction((transaction) =>
    Effect.gen(function* () {
      const sequence = yield* transaction.nextSequence("owner");
      yield* transaction.compareAndSet({
        expectedRevision,
        key: key("record"),
        value: String(sequence),
      });
      return sequence;
    }),
  );

export const retry: ConformanceCase = {
  name: "retries a refused transaction from a clean stage",
  run: (harness) =>
    onNewStore(harness, (store) =>
      Effect.gen(function* () {
        expect(yield* sequencedWrite(store, 0n)).toBe(1n);
        const refused = yield* Effect.flip(sequencedWrite(store, 0n));
        expect(refused).toMatchObject({ _tag: "RevisionConflict", actual: 1n });
        expect(yield* sequencedWrite(store, 1n)).toBe(2n);
        const lease = yield* acquire(store, "first");
        const fenced = yield* Effect.flip(
          fencedWrite(store, { epoch: lease.epoch + 1n, value: "stale" }),
        );
        expect(fenced._tag).toBe("LeaseFenced");
        yield* fencedWrite(store, { epoch: lease.epoch, value: "current" });
        expect(yield* readValue(store, "record")).toEqual(Option.some("2"));
        expect(yield* readValue(store, "fenced")).toEqual(
          Option.some("current"),
        );
      }),
    ).pipe(Effect.asVoid),
};

const commitBeforeCrash = (store: Store) =>
  store.transaction((transaction) =>
    Effect.gen(function* () {
      yield* transaction.compareAndSet({
        expectedRevision: 0n,
        key: key("survivor"),
        value: "committed",
      });
      yield* transaction.nextSequence("owner");
      yield* transaction.acquireLease({
        holder: "before-crash",
        name: LEASE,
        ttlMilliseconds: TTL_MILLISECONDS,
      });
    }),
  );

const expectCommittedState = (store: Store) =>
  store.transaction((transaction) =>
    Effect.gen(function* () {
      const record = yield* transaction.read(key("survivor"));
      expect(Option.getOrThrow(record)).toMatchObject({
        revision: 1n,
        value: "committed",
      });
      expect(yield* transaction.nextSequence("owner")).toBe(2n);
      const lease = yield* transaction.acquireLease({
        holder: "after-crash",
        name: LEASE,
        ttlMilliseconds: TTL_MILLISECONDS,
      });
      expect(lease.epoch).toBe(2n);
    }),
  );

export const crashRecovery: ConformanceCase = {
  name: "reopens after a writer died inside a transaction with only committed state",
  run: (harness) =>
    Effect.gen(function* () {
      const location = yield* onNewStore(harness, commitBeforeCrash);
      yield* harness.crashMidTransaction(location, {
        owner: "owner",
        record: key("survivor"),
        revision: 2n,
        sequence: 5n,
      });
      yield* TestClock.adjust(TTL_MILLISECONDS * 2);
      yield* withStore(harness, location, expectCommittedState);
    }),
};
