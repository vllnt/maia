import type { DatabaseSync } from "node:sqlite";

import type { GoalListParameters, GoalListResult } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { PreviewProofs } from "../session/preview-proof/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import { type GoalBudgetSpend, spendGoalBudget } from "./budget.js";
import type { GoalRequest, GoalResult } from "./contract.js";
import { type GoalListReader, listGoals } from "./list.js";
import { pendingPauseInterrupts } from "./pause.js";
import { requirePersonWhilePaused } from "./paused.js";
import {
  type GoalRecord,
  type ListedGoal,
  readGoalRecord,
  readOpenGoals,
} from "./records.js";
import { executeGoalStoreRequest } from "./store.js";

export type GoalDatabaseOperations = {
  /** Operator requests; each runs at the Node's single writer lock. */
  readonly executeGoalRequest: (
    actorId: string,
    request: GoalRequest,
    actingSessionId?: string,
  ) => Effect.Effect<GoalResult, NodeRuntimeError>;
  /** The goals of a Project a Session's own credential reaches, by its role; see `listGoals`. */
  readonly listSessionGoals: (
    reader: Extract<GoalListReader, { readonly kind: "session" }>,
    parameters: GoalListParameters,
  ) => Effect.Effect<GoalListResult, NodeRuntimeError>;
  /** The turn interrupts a confirmed pause still owes; see `pendingPauseInterrupts`. */
  readonly pendingPauseInterrupts: (
    input: Parameters<typeof pendingPauseInterrupts>[1],
  ) => Effect.Effect<
    ReturnType<typeof pendingPauseInterrupts>,
    NodeRuntimeError
  >;
  /** The open goals of listed Sessions; `session.list` carries them. */
  readonly readOpenGoals: (
    sessionIds: readonly string[],
  ) => Effect.Effect<readonly ListedGoal[], NodeRuntimeError>;
  /** A Session's goal record, or none when no goal was ever set; the executor delivery reads it. */
  readonly readSessionGoal: (
    sessionId: string,
  ) => Effect.Effect<GoalRecord | undefined, NodeRuntimeError>;
  /** Refuses an agent's new work while a person's pause holds the Session or one above it; see `requirePersonWhilePaused`. */
  readonly requirePersonWhilePaused: (
    input: Parameters<typeof requirePersonWhilePaused>[1],
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Counts one new turn against the Session's goal budget; see `spendGoalBudget`. */
  readonly spendGoalBudget: (
    sessionId: string,
  ) => Effect.Effect<GoalBudgetSpend, NodeRuntimeError>;
};

export type GoalDatabaseInput = {
  readonly database: DatabaseSync;
  /** The Node's one set of preview proofs, which the Session previews share. */
  readonly previewProofs: PreviewProofs;
  readonly semaphore: Semaphore.Semaphore;
};

/** A Session's goal record from the Node's one connection. */
const readSessionGoalOf = (database: DatabaseSync) => (sessionId: string) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Session goal could not be read.",
      ),
    try: () => readGoalRecord(database, sessionId),
  });

/** Goal storage over the Node's one connection. */
export const makeGoalDatabaseOperations = ({
  database,
  previewProofs,
  semaphore,
}: GoalDatabaseInput): GoalDatabaseOperations => ({
  executeGoalRequest: (actorId, request, actingSessionId) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeGoalStoreRequest(
        { actingSessionId, actorId, database, now, previewProofs },
        request,
      ),
    ),
  listSessionGoals: (reader, parameters) =>
    wrapStoreRead(() => listGoals(database, reader, parameters)),
  pendingPauseInterrupts: (input) =>
    wrapStoreRead(() => pendingPauseInterrupts(database, input)),
  readOpenGoals: (sessionIds) =>
    wrapStoreRead(() => readOpenGoals(database, sessionIds)),
  readSessionGoal: readSessionGoalOf(database),
  requirePersonWhilePaused: (input) =>
    wrapStoreRead(() => {
      requirePersonWhilePaused(database, input);
    }),
  spendGoalBudget: (sessionId) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      spendGoalBudget(database, sessionId, now),
    ),
});
