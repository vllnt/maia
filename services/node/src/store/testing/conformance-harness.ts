import { Effect, type Layer, Option, type Scope } from "effect";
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

export type Store = CoordinationStore["Service"];

export const key = (name: string): RecordKey => ({
  key: name,
  namespace: "conformance",
});

export const LEASE = "lease";

export const TTL_MILLISECONDS = 1000;

/** Runs `use` against the store opened on `location`, then closes it. */
export const withStore = <TValue, TError>(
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
export const onNewStore = <TError>(
  harness: ConformanceHarness,
  use: (store: Store) => Effect.Effect<void, TError, Scope.Scope>,
) =>
  Effect.tap(harness.location, (location) => withStore(harness, location, use));

export const readValue = (store: Store, name: string) =>
  store.transaction((transaction) =>
    Effect.map(
      transaction.read(key(name)),
      Option.map((record) => record.value),
    ),
  );

export const revisionOf = (
  record: Option.Option<{ readonly revision: bigint }>,
) =>
  Option.match(record, { onNone: () => 0n, onSome: (value) => value.revision });

export const acquire = (store: Store, holder: string) =>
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
export const failingBody = (transaction: StoreTransaction) =>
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
export const conflictingBody = (transaction: StoreTransaction) =>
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

export const expectNothingCommitted = (store: Store) =>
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
