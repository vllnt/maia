import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { wrapStoreWrite } from "../storage/journal/index.js";

import type { GoalRequest, GoalResult } from "./contract.js";
import { type GoalRecord, readGoalRecord } from "./records.js";
import { executeGoalStoreRequest } from "./store.js";

export type GoalDatabaseOperations = {
  /** Operator requests; each runs at the Node's single writer lock. */
  readonly executeGoalRequest: (
    actorId: string,
    request: GoalRequest,
  ) => Effect.Effect<GoalResult, NodeRuntimeError>;
  /** A Session's goal record, or none when no goal was ever set; the executor delivery reads it. */
  readonly readSessionGoal: (
    sessionId: string,
  ) => Effect.Effect<GoalRecord | undefined, NodeRuntimeError>;
};

export type GoalDatabaseInput = {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
};

/** Goal storage over the Node's one connection. */
export const makeGoalDatabaseOperations = ({
  database,
  semaphore,
}: GoalDatabaseInput): GoalDatabaseOperations => ({
  executeGoalRequest: (actorId, request) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeGoalStoreRequest({ actorId, database, now }, request),
    ),
  readSessionGoal: (sessionId) =>
    Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The Session goal could not be read.",
        ),
      try: () => readGoalRecord(database, sessionId),
    }),
});
