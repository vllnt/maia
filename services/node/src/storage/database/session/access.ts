import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

export const wrapSessionRead = <TValue>(
  operation: () => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Maia session store could not be read.",
      ),
    try: operation,
  });

export const writeSession = <TValue>(
  message: string,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.gen(function* () {
    const recordedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* Effect.try({
      catch: (error) => asNodeRuntimeError(error, "storage_failed", message),
      try: () => operation(recordedAt),
    });
  });

export const withSessionWrite = <TValue>(
  semaphore: Semaphore.Semaphore,
  message: string,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  semaphore.withPermit(writeSession(message, operation));
