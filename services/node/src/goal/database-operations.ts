import type { DatabaseSync } from "node:sqlite";

import {
  type GoalListParameters,
  type GoalListResult,
  goalMarkParametersSchema,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import { kernelCall, type KernelOperation } from "../kernel/index.js";
import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { PreviewProofs } from "../session/preview-proof/index.js";
import {
  wrapStoreRead,
  wrapStoreWrite,
  wrapStoreWriteAtLock,
} from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import { type GoalBudgetSpend, spendGoalBudget } from "./budget.js";
import type {
  GoalCaller,
  GoalKernelRequest,
  GoalRequest,
  GoalResult,
} from "./contract.js";
import { type GoalListReader, listGoals } from "./list.js";
import { markGoal, ownGoalDenied, replayGoalCommand } from "./mutations.js";
import { pendingPauseInterrupts } from "./pause.js";
import { requirePersonWhilePaused } from "./paused.js";
import {
  type GoalRecord,
  type ListedGoal,
  readGoalRecord,
  readOpenGoals,
} from "./records.js";
import { decodeGoalRequest, executeGoalStoreRequest } from "./store.js";

/** `goal.mark` as the kernel runs it. */
export type GoalMarkOperation = KernelOperation<
  GoalCaller,
  GoalKernelRequest["parameters"],
  GoalResult
>;

export type GoalDatabaseOperations = {
  /** Operator requests; each runs at the Node's single writer lock, a mark through the kernel. */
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
  /** The one mark path: the person's and the parent's requests both run it through the kernel. */
  readonly mark: GoalMarkOperation;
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

const markRequest = (
  parameters: GoalKernelRequest["parameters"],
): GoalKernelRequest => ({ method: "goal.mark", parameters });

/** The mark's lookup and change share one immediate transaction, whose clock reads after the writer lock. */
const transactMarkWith =
  ({ database, semaphore }: GoalDatabaseInput): GoalMarkOperation["transact"] =>
  (caller, body) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) => {
      try {
        return inImmediateTransaction(database, () => {
          const context = { ...caller, database, now: sampleNow() };
          return body({
            apply: (parameters) => markGoal(context, markRequest(parameters)),
            replay: (parameters) =>
              replayGoalCommand(context, markRequest(parameters)),
          });
        });
      } catch (error) {
        throw asNodeRuntimeError(
          error,
          "storage_failed",
          "The goal request could not be completed.",
        );
      }
    });

/** A person or a parent marks; a Session never marks its own goal. */
const markWith = (input: GoalDatabaseInput): GoalMarkOperation => ({
  authorize: (caller, { sessionId }) =>
    caller.actingSessionId === sessionId
      ? Effect.fail(ownGoalDenied())
      : Effect.void,
  method: "goal.mark",
  parameters: goalMarkParametersSchema,
  transact: transactMarkWith(input),
});

/** The whole mark request decodes, before the kernel and its writer lock. */
const decodeMark = (request: GoalRequest) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "frame_invalid",
        "The goal request is invalid.",
      ),
    try: () =>
      decodeGoalRequest(
        request,
        (parsed): parsed is GoalKernelRequest => parsed.method === "goal.mark",
      ),
  });

/** A mark runs through the kernel for the caller named; every other request keeps the store path. */
const executeWith =
  (
    { database, previewProofs, semaphore }: GoalDatabaseInput,
    mark: GoalMarkOperation,
  ): GoalDatabaseOperations["executeGoalRequest"] =>
  (actorId, request, actingSessionId) =>
    request.method === "goal.mark"
      ? Effect.flatMap(decodeMark(request), ({ parameters }) =>
          kernelCall(mark, {
            authenticate: Effect.succeed(
              actingSessionId === undefined
                ? { actorId }
                : { actingSessionId, actorId },
            ),
            input: parameters,
          }),
        )
      : wrapStoreWrite(semaphore, Effect.void, (now) =>
          executeGoalStoreRequest(
            { actingSessionId, actorId, database, now, previewProofs },
            request,
          ),
        );

/** Goal storage over the Node's one connection. */
export const makeGoalDatabaseOperations = (
  storage: GoalDatabaseInput,
): GoalDatabaseOperations => {
  const { database, semaphore } = storage;
  const mark = markWith(storage);
  return {
    executeGoalRequest: executeWith(storage, mark),
    listSessionGoals: (reader, parameters) =>
      wrapStoreRead(() => listGoals(database, reader, parameters)),
    mark,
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
  };
};
