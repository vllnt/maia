import type { DatabaseSync } from "node:sqlite";

import type {
  ExecutionPlacementCreateParameters,
  ExecutionPlacementCreateResult,
  ExecutionPlacementShowParameters,
  ExecutionPlacementShowResult,
} from "@maiaos/protocol/execution-candidate";
import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  createAttemptPlacement,
  createSessionPlacement,
  showExecutionPlacement,
} from "./placement-storage.js";
import {
  makeRelocationDatabaseOperations,
  type RelocationDatabaseOperations,
} from "./relocation-database-operations.js";

export type PlacementDatabaseOperations = RelocationDatabaseOperations & {
  readonly createExecutionPlacement: (input: {
    readonly actorId: string;
    readonly parameters: ExecutionPlacementCreateParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<ExecutionPlacementCreateResult, NodeRuntimeError>;
  readonly showExecutionPlacement: (
    parameters: ExecutionPlacementShowParameters,
  ) => Effect.Effect<ExecutionPlacementShowResult, NodeRuntimeError>;
};

const withPlacementWrite = <TValue>(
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
            "The execution placement could not be persisted.",
          ),
        try: () => operation(recordedAt),
      });
    }),
  );

const createPlacement = (
  database: DatabaseSync,
  input: Parameters<PlacementDatabaseOperations["createExecutionPlacement"]>[0],
  recordedAt: string,
): ExecutionPlacementCreateResult =>
  "sessionId" in input.parameters
    ? createSessionPlacement(
        database,
        {
          actorId: input.actorId,
          parameters: input.parameters,
          requestDigest: input.requestDigest,
        },
        recordedAt,
      )
    : createAttemptPlacement(
        database,
        {
          actorId: input.actorId,
          parameters: input.parameters,
          requestDigest: input.requestDigest,
        },
        recordedAt,
      );

export const makePlacementDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): PlacementDatabaseOperations => ({
  ...makeRelocationDatabaseOperations(database, semaphore),
  createExecutionPlacement: (input) =>
    withPlacementWrite(semaphore, (recordedAt) =>
      createPlacement(database, input, recordedAt),
    ),
  showExecutionPlacement: (parameters) =>
    Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The execution placement could not be read.",
        ),
      try: () => showExecutionPlacement(database, parameters),
    }),
});
