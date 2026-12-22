import { Effect, Exit, Option } from "effect";
import { expect } from "vitest";

import type { StoreTransaction } from "../store.js";

import {
  conflictingBody,
  type ConformanceCase,
  expectNothingCommitted,
  failingBody,
  key,
  onNewStore,
  readValue,
  revisionOf,
  type Store,
  withStore,
} from "./conformance-harness.js";
import { leaseFencing, leaseRequests } from "./conformance-leases.js";
import { crashRecovery, interruption, retry } from "./conformance-recovery.js";
export {
  type ConformanceCase,
  type ConformanceHarness,
} from "./conformance-harness.js";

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
