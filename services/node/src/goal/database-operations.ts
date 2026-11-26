import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { wrapStoreWrite } from "../storage/journal/index.js";

import { type GoalBudgetSpend, spendGoalBudget } from "./budget.js";
import type { GoalRequest, GoalResult } from "./contract.js";
import { type GoalRecord, readGoalRecord } from "./records.js";
import { executeGoalStoreRequest } from "./store.js";

export type GoalDatabaseOperations = {
  /** Operator requests; each runs at the Node's single writer lock. */
  readonly executeGoalRequest: (
    actorId: string,
    request: GoalRequest,
    actingSessionId?: string,
  ) => Effect.Effect<GoalResult, NodeRuntimeError>;
  /** A Session's goal record, or none when no goal was ever set; the executor delivery reads it. */
  readonly readSessionGoal: (
    sessionId: string,
  ) => Effect.Effect<GoalRecord | undefined, NodeRuntimeError>;
  /** Counts one new turn against the Session's goal budget; see `spendGoalBudget`. */
  readonly spendGoalBudget: (
    sessionId: string,
  ) => Effect.Effect<GoalBudgetSpend, NodeRuntimeError>;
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
  executeGoalRequest: (actorId, request, actingSessionId) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeGoalStoreRequest(
        { actingSessionId, actorId, database, now },
        request,
      ),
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
  spendGoalBudget: (sessionId) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      spendGoalBudget(database, sessionId, now),
    ),
});
