import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  acquire,
  type ConformanceCase,
  key,
  LEASE,
  onNewStore,
  readValue,
  revisionOf,
  type Store,
  TTL_MILLISECONDS,
} from "./conformance-harness.js";

/** Writes `value` in a transaction fenced on `epoch`; `delay` passes inside the body. */
export const fencedWrite = (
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

export const leaseFencing: ConformanceCase = {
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

export const leaseRequests: ConformanceCase = {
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
