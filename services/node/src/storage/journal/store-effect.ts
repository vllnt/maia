import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

export const wrapStoreRead = <TValue>(
  operation: () => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Maia project workspace store could not be read.",
      ),
    try: operation,
  });

export const wrapStoreWriteAtLock = <TValue>(
  semaphore: Semaphore.Semaphore,
  verifyAuthority: Effect.Effect<void, NodeRuntimeError>,
  operation: (sampleNow: () => string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  semaphore.withPermit(
    Effect.gen(function* () {
      yield* verifyAuthority;
      const clock = yield* Effect.clockWith(Effect.succeed);
      return yield* Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia project workspace command could not be persisted.",
          ),
        try: () =>
          operation(() =>
            DateTime.formatIso(
              DateTime.makeUnsafe(clock.currentTimeMillisUnsafe()),
            ),
          ),
      });
    }),
  );

export const wrapStoreWrite = <TValue>(
  semaphore: Semaphore.Semaphore,
  verifyAuthority: Effect.Effect<void, NodeRuntimeError>,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  wrapStoreWriteAtLock(semaphore, verifyAuthority, (sampleNow) =>
    operation(sampleNow()),
  );
