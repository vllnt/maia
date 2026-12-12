import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  type Layer,
  Option,
  type Scope,
} from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  CoordinationStore,
  type MigrationRefused,
  type RecordKey,
  type StoreFailure,
  type StoreTransaction,
} from "../store.js";

/**
 * What an adapter supplies to run the conformance cases. A location is one
 * durable database the adapter can open again after it closed or crashed.
 */
export type ConformanceHarness = {
  /**
   * Kills a writer in the middle of a transaction on `location`: it has
   * written `record` at revision `revision` and advanced the sequence of
   * `owner` to `sequence`, and it never commits.
   */
  readonly crashMidTransaction: (
    location: string,
    input: {
      readonly owner: string;
      readonly record: RecordKey;
      readonly revision: bigint;
      readonly sequence: bigint;
    },
  ) => Effect.Effect<void, unknown, Scope.Scope>;
  /** A new, empty location, removed when the scope closes. */
  readonly location: Effect.Effect<string, unknown, Scope.Scope>;
  /** The store on `location`; closing the layer's scope closes the connection. */
  readonly open: (
    location: string,
  ) => Layer.Layer<CoordinationStore, MigrationRefused | StoreFailure>;
};

/** One conformance case; it runs under the test clock in a scope. */
export type ConformanceCase = {
  readonly name: string;
  readonly run: (
    harness: ConformanceHarness,
  ) => Effect.Effect<void, unknown, Scope.Scope>;
};

type Store = CoordinationStore["Service"];

const key = (name: string): RecordKey => ({
  key: name,
  namespace: "conformance",
});

const LEASE = "lease";
const TTL_MILLISECONDS = 1000;

/** Runs `use` against the store opened on `location`, then closes it. */
const withStore = <TValue, TError>(
  harness: ConformanceHarness,
  location: string,
  use: (store: Store) => Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  Effect.scoped(
    Effect.flatMap(Effect.service(CoordinationStore), use).pipe(
      Effect.provide(harness.open(location)),
    ),
  );

/** Opens a new location, runs `use` on it, and returns the location. */
const onNewStore = <TError>(
  harness: ConformanceHarness,
  use: (store: Store) => Effect.Effect<void, TError, Scope.Scope>,
) =>
  Effect.tap(harness.location, (location) => withStore(harness, location, use));

const readValue = (store: Store, name: string) =>
  store.transaction((transaction) =>
    Effect.map(
      transaction.read(key(name)),
      Option.map((record) => record.value),
    ),
  );

const revisionOf = (record: Option.Option<{ readonly revision: bigint }>) =>
  Option.match(record, { onNone: () => 0n, onSome: (value) => value.revision });

const acquire = (store: Store, holder: string) =>
  store.transaction((transaction) =>
    transaction.acquireLease({
      holder,
      name: LEASE,
      ttlMilliseconds: TTL_MILLISECONDS,
    }),
  );

class BodyFailed {
  readonly _tag = "BodyFailed";
}

/** Stages a record, a sequence step and a lease, then fails after a yield. */
const failingBody = (transaction: StoreTransaction) =>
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
    yield* Effect.yieldNow;
    return yield* Effect.fail(new BodyFailed());
  });

/** Stages one good write, then a write the store must refuse. */
const conflictingBody = (transaction: StoreTransaction) =>
  Effect.gen(function* () {
    yield* transaction.compareAndSet({
      expectedRevision: 0n,
      key: key("b"),
      value: "lost",
    });
    yield* transaction.compareAndSet({
      expectedRevision: 0n,
      key: key("b"),
      value: "second",
    });
  });

const expectNothingCommitted = (store: Store) =>
  store.transaction((transaction) =>
    Effect.gen(function* () {
      expect(yield* transaction.read(key("a"))).toEqual(Option.none());
      expect(yield* transaction.read(key("b"))).toEqual(Option.none());
      expect(yield* transaction.nextSequence("owner")).toBe(1n);
      const lease = yield* transaction.acquireLease({
        holder: "other",
        name: LEASE,
        ttlMilliseconds: TTL_MILLISECONDS,
      });
      expect(lease.epoch).toBe(1n);
    }),
  );

const atomicity: ConformanceCase = {
  name: "commits every write of a transaction or none of them",
  run: (harness) =>
    Effect.gen(function* () {
      const location = yield* onNewStore(harness, (store) =>
        Effect.gen(function* () {
          const failed = yield* Effect.exit(store.transaction(failingBody));
          expect(Exit.isFailure(failed)).toBe(true);
          const refused = yield* Effect.flip(
            store.transaction(conflictingBody),
          );
          expect(refused._tag).toBe("RevisionConflict");
          yield* expectNothingCommitted(store);
        }),
      );
      yield* withStore(harness, location, (store) =>
        Effect.gen(function* () {
          expect(yield* readValue(store, "a")).toEqual(Option.none());
          const next = yield* store.transaction((transaction) =>
            transaction.nextSequence("owner"),
          );
          expect(next).toBe(2n);
        }),
      );
    }),
};

/** Reads the counter, yields, takes a sequence value and writes both. */
const countingBody = (index: number) => (transaction: StoreTransaction) =>
  Effect.gen(function* () {
    const revision = revisionOf(yield* transaction.read(key("counter")));
    yield* Effect.yieldNow;
    const sequence = yield* transaction.nextSequence("owner");
    yield* Effect.yieldNow;
    yield* transaction.compareAndSet({
      expectedRevision: revision,
      key: key("counter"),
      value: `${String(index)}:${String(sequence)}`,
    });
    return sequence;
  });

const ordering: ConformanceCase = {
  name: "orders each owner's sequence and serializes transactions that yield",
  run: (harness) =>
    onNewStore(harness, (store) =>
      Effect.gen(function* () {
        const allocations = yield* Effect.forEach(
          Array.from({ length: 8 }, (_, index) => index),
          (index) => store.transaction(countingBody(index)),
          { concurrency: "unbounded" },
        );
        expect(new Set(allocations)).toEqual(
          new Set([1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n]),
        );
        const last = yield* store.transaction((transaction) =>
          Effect.gen(function* () {
            expect(yield* transaction.nextSequence("other")).toBe(1n);
            return yield* transaction.read(key("counter"));
          }),
        );
        expect(revisionOf(last)).toBe(8n);
        expect(Option.getOrThrow(last).value).toMatch(/:8$/u);
      }),
    ).pipe(Effect.asVoid),
};

const writeRecord = (store: Store, expectedRevision: bigint, value: string) =>
  store.transaction((transaction) =>
    transaction.compareAndSet({
      expectedRevision,
      key: key("record"),
      value,
    }),
  );

const compareAndSet: ConformanceCase = {
  name: "refuses a compare-and-set from a stale revision",
  run: (harness) =>
    onNewStore(harness, (store) =>
      Effect.gen(function* () {
        const created = yield* store.transaction((transaction) =>
          Effect.andThen(
            transaction.compareAndSet({
              expectedRevision: 0n,
              key: key("record"),
              value: "one",
            }),
            (first) =>
              transaction.compareAndSet({
                expectedRevision: first.revision,
                key: key("record"),
                value: "two",
              }),
          ),
        );
        expect(created.revision).toBe(2n);
        const duplicate = yield* Effect.flip(writeRecord(store, 0n, "again"));
        expect(duplicate).toMatchObject({ actual: 2n, expected: 0n });
        const stale = yield* Effect.flip(writeRecord(store, 1n, "stale"));
        expect(stale).toMatchObject({ actual: 2n, expected: 1n });
        expect(yield* readValue(store, "record")).toEqual(Option.some("two"));
      }),
    ).pipe(Effect.asVoid),
};

/** Writes `value` in a transaction fenced on `epoch`; `delay` passes inside the body. */
const fencedWrite = (
  store: Store,
  { epoch, value }: { readonly epoch: bigint; readonly value: string },
  delay = 0,
) =>
  store.transaction((transaction) =>
    Effect.gen(function* () {
      yield* transaction.fence({ epoch, name: LEASE });
      const current = yield* transaction.read(key("fenced"));
      yield* transaction.compareAndSet({
        expectedRevision: revisionOf(current),
        key: key("fenced"),
        value,
      });
      if (delay > 0) yield* Effect.sleep(delay);
    }),
  );

/** The first holder keeps and renews the lease, then loses it to expiry. */
const takeOver = (store: Store) =>
  Effect.gen(function* () {
    const first = yield* acquire(store, "first");
    expect(first.epoch).toBe(1n);
    const held = yield* Effect.flip(acquire(store, "second"));
    expect(held._tag).toBe("LeaseHeld");
    expect((yield* acquire(store, "first")).epoch).toBe(1n);
    yield* fencedWrite(store, { epoch: first.epoch, value: "first" });
    yield* TestClock.adjust(TTL_MILLISECONDS * 2);
    const second = yield* acquire(store, "second");
    expect(second.epoch).toBe(2n);
    const stale = yield* Effect.flip(
      fencedWrite(store, { epoch: first.epoch, value: "stale" }),
    );
    expect(stale).toMatchObject({ _tag: "LeaseFenced", epoch: 1n });
    yield* fencedWrite(store, { epoch: second.epoch, value: "second" });
    return second.epoch;
  });

const leaseFencing: ConformanceCase = {
  name: "fences a write on a lease epoch that a takeover or expiry ended",
  run: (harness) =>
    onNewStore(harness, (store) =>
      Effect.gen(function* () {
        const epoch = yield* takeOver(store);
        const lapsing = yield* Effect.forkChild(
          fencedWrite(store, { epoch, value: "lapsed" }, TTL_MILLISECONDS * 2),
        );
        yield* TestClock.adjust(TTL_MILLISECONDS * 2);
        expect(yield* Effect.flip(Fiber.join(lapsing))).toMatchObject({
          _tag: "LeaseFenced",
          epoch,
          lease: LEASE,
        });
        expect(yield* readValue(store, "fenced")).toEqual(
          Option.some("second"),
        );
        expect((yield* acquire(store, "second")).epoch).toBe(epoch + 1n);
      }),
    ).pipe(Effect.asVoid),
};

/** Two fences on one lease both hold at commit, so a lapsed first epoch fails it. */
const fenceEveryEpoch = (store: Store) =>
  store.transaction((transaction) =>
    Effect.gen(function* () {
      const first = yield* transaction.acquireLease({
        holder: "first",
        name: LEASE,
        ttlMilliseconds: TTL_MILLISECONDS,
      });
      yield* transaction.fence({ epoch: first.epoch, name: LEASE });
      yield* Effect.sleep(TTL_MILLISECONDS * 2);
      const second = yield* transaction.acquireLease({
        holder: "second",
        name: LEASE,
        ttlMilliseconds: TTL_MILLISECONDS,
      });
      yield* transaction.fence({ epoch: second.epoch, name: LEASE });
    }),
  );

const leaseRequests: ConformanceCase = {
  name: "refuses a lease without a positive whole duration and checks every fence",
  run: (harness) =>
    onNewStore(harness, (store) =>
      Effect.gen(function* () {
        const refusals = yield* Effect.forEach(
          [0, -1, 1.5, Number.NaN],
          (ttlMilliseconds) =>
            Effect.flip(
              store.transaction((transaction) =>
                transaction.acquireLease({
                  holder: "a",
                  name: LEASE,
                  ttlMilliseconds,
                }),
              ),
            ),
        );
        refusals.forEach((refused) => {
          expect(refused).toMatchObject({ _tag: "StoreFailure" });
        });
        const fenced = yield* Effect.forkChild(fenceEveryEpoch(store));
        yield* TestClock.adjust(TTL_MILLISECONDS * 2);
        expect(yield* Effect.flip(Fiber.join(fenced))).toMatchObject({
          _tag: "LeaseFenced",
          epoch: 1n,
        });
        expect((yield* acquire(store, "other")).epoch).toBe(1n);
      }),
    ).pipe(Effect.asVoid),
};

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

const interruption: ConformanceCase = {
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

const retry: ConformanceCase = {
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

const crashRecovery: ConformanceCase = {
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

/** The cases every coordination store adapter passes. */
export const coordinationStoreConformance: readonly ConformanceCase[] = [
  atomicity,
  ordering,
  compareAndSet,
  leaseFencing,
  leaseRequests,
  interruption,
  retry,
  crashRecovery,
];
