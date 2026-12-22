import type { DatabaseSync } from "node:sqlite";

import type {
  ExecutionRelocationApplyParameters,
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanParameters,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileParameters,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowParameters,
  ExecutionRelocationShowResult,
} from "@maiaos/protocol/execution-candidate";
import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  applyExecutionRelocation,
  executionRelocationApplyRequestDigest,
  executionRelocationReconcileRequestDigest,
  planExecutionRelocation,
  reconcileDispatchingExecutionRelocations,
  reconcileExecutionRelocation,
  showExecutionRelocation,
} from "./relocation-storage.js";

export type RelocationDatabaseOperations = {
  readonly applyExecutionRelocation: (
    parameters: ExecutionRelocationApplyParameters,
  ) => Effect.Effect<ExecutionRelocationApplyResult, NodeRuntimeError>;
  readonly planExecutionRelocation: (
    parameters: ExecutionRelocationPlanParameters,
  ) => Effect.Effect<ExecutionRelocationPlanResult, NodeRuntimeError>;
  readonly reconcileExecutionRelocation: (
    parameters: ExecutionRelocationReconcileParameters,
  ) => Effect.Effect<ExecutionRelocationReconcileResult, NodeRuntimeError>;
  readonly showExecutionRelocation: (
    parameters: ExecutionRelocationShowParameters,
  ) => Effect.Effect<ExecutionRelocationShowResult, NodeRuntimeError>;
};

const withRelocationWrite = <TValue>(
  semaphore: Semaphore.Semaphore,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  semaphore.withPermit(
    Effect.gen(function* () {
      const recordedAt = DateTime.formatIso(yield* DateTime.now);
      return yield* Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The execution relocation could not be persisted.",
          ),
        try: () => operation(recordedAt),
      });
    }),
  );

const readRelocation = <TValue>(
  failed: string,
  operation: () => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({
    catch: (error) => asNodeRuntimeError(error, "storage_failed", failed),
    try: operation,
  });

export const makeRelocationDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): RelocationDatabaseOperations => ({
  applyExecutionRelocation: (parameters) =>
    withRelocationWrite(semaphore, (recordedAt) =>
      applyExecutionRelocation(database, {
        parameters,
        recordedAt,
        requestDigest: executionRelocationApplyRequestDigest(parameters),
      }),
    ),
  planExecutionRelocation: (parameters) =>
    readRelocation("The execution relocation plan could not be read.", () =>
      planExecutionRelocation(database, parameters),
    ),
  reconcileExecutionRelocation: (parameters) =>
    withRelocationWrite(semaphore, (recordedAt) =>
      reconcileExecutionRelocation(database, {
        parameters,
        recordedAt,
        requestDigest: executionRelocationReconcileRequestDigest(parameters),
      }),
    ),
  showExecutionRelocation: (parameters) =>
    readRelocation("The execution relocation could not be read.", () =>
      showExecutionRelocation(database, parameters),
    ),
});

export const recoverExecutionRelocationOperations = Effect.fn(
  "ExecutionDatabase.recoverRelocations",
)(function* (database: DatabaseSync): Effect.fn.Return<void, NodeRuntimeError> {
  const recordedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "Execution relocation recovery failed.",
      ),
    try: () => reconcileDispatchingExecutionRelocations(database, recordedAt),
  });
});
