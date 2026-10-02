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

export const wrapStoreWrite = <TValue>(
  semaphore: Semaphore.Semaphore,
  verifyAuthority: Effect.Effect<void, NodeRuntimeError>,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  semaphore.withPermit(
    Effect.gen(function* () {
      yield* verifyAuthority;
      const recordedAt = DateTime.formatIso(yield* DateTime.now);
      return yield* Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia project workspace command could not be persisted.",
          ),
        try: () => operation(recordedAt),
      });
    }),
  );
