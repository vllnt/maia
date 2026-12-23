import type { DatabaseSync } from "node:sqlite";

import {
  goalClearParametersSchema,
  type GoalListParameters,
  type GoalListResult,
  goalMarkParametersSchema,
  goalSetParametersSchema,
  goalTransitionParametersSchema,
  goalUpdateParametersSchema,
  type RuntimeSchema,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import { kernelCall, type KernelOperation } from "../../kernel/index.js";
import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { PreviewProofs } from "../../session/preview-proof/index.js";
import {
  wrapStoreRead,
  wrapStoreWrite,
  wrapStoreWriteAtLock,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { type GoalBudgetSpend, spendGoalBudget } from "../mutations/index.js";
import {
  applyGoalCommand,
  ownGoalDenied,
  replayGoalCommand,
} from "../mutations/index.js";
import { pendingPauseInterrupts } from "../mutations/index.js";
import { type GoalListReader, listGoals } from "../reads/index.js";
import {
  type GoalCaller,
  type GoalMutationRequest,
  type GoalRequest,
  type GoalResult,
  isGoalMutationRequest,
} from "../records/index.js";
import { requirePersonWhilePaused } from "../records/index.js";
import {
  type GoalRecord,
  type ListedGoal,
  readGoalRecord,
  readOpenGoals,
} from "../records/index.js";

import { decodeGoalRequest, executeGoalStoreRequest } from "./store.js";

type GoalChange<TMethod extends GoalMutationRequest["method"]> = Extract<
  GoalMutationRequest,
  { readonly method: TMethod }
>;

/** One goal change as the kernel runs it. */
export type GoalKernelOperation<TMethod extends GoalMutationRequest["method"]> =
  KernelOperation<GoalCaller, GoalChange<TMethod>["parameters"], GoalResult>;

/** Every goal change, by method; each runs through the kernel. */
export type GoalKernel = {
  readonly [
    TMethod in GoalMutationRequest["method"]
  ]: GoalKernelOperation<TMethod>;
};

export type GoalDatabaseOperations = {
  /** Operator requests; each runs at the Node's single writer lock, a change through the kernel. */
  readonly executeGoalRequest: (
    actorId: string,
    request: GoalRequest,
    actingSessionId?: string,
  ) => Effect.Effect<GoalResult, NodeRuntimeError>;
  /** The one path of each change: the person's and the parent's requests both run it through the kernel. */
  readonly kernel: GoalKernel;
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

/** How the kernel runs one change: its strict schema and the request it rebuilds from the decoded parameters. */
type ChangeOf<TMethod extends GoalMutationRequest["method"]> = {
  readonly method: TMethod;
  readonly parameters: RuntimeSchema<GoalChange<TMethod>["parameters"]>;
  readonly request: (
    parameters: GoalChange<TMethod>["parameters"],
  ) => GoalChange<TMethod>;
};

/**
 * A person or a parent changes a goal; a Session never changes its own. The
 * lookup and the change share one immediate transaction, whose clock reads
 * after the writer lock.
 */
const operationWith = <TMethod extends GoalMutationRequest["method"]>(
  { database, semaphore }: GoalDatabaseInput,
  { method, parameters, request }: ChangeOf<TMethod>,
): GoalKernelOperation<TMethod> => ({
  authorize: (caller, { sessionId }) =>
    caller.actingSessionId === sessionId
      ? Effect.fail(ownGoalDenied())
      : Effect.void,
  method,
  parameters,
  transact: (caller, body) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) => {
      try {
        return inImmediateTransaction(database, () => {
          const context = { ...caller, database, now: sampleNow() };
          return body({
            apply: (decoded) => applyGoalCommand(context, request(decoded)),
            replay: (decoded) => replayGoalCommand(context, request(decoded)),
          });
        });
      } catch (error) {
        throw asNodeRuntimeError(
          error,
          "storage_failed",
          "The goal request could not be completed.",
        );
      }
    }),
});

const kernelWith = (input: GoalDatabaseInput): GoalKernel => ({
  ["goal.clear"]: operationWith(input, {
    method: "goal.clear",
    parameters: goalClearParametersSchema,
    request: (parameters) => ({ method: "goal.clear", parameters }),
  }),
  ["goal.mark"]: operationWith(input, {
    method: "goal.mark",
    parameters: goalMarkParametersSchema,
    request: (parameters) => ({ method: "goal.mark", parameters }),
  }),
  ["goal.set"]: operationWith(input, {
    method: "goal.set",
    parameters: goalSetParametersSchema,
    request: (parameters) => ({ method: "goal.set", parameters }),
  }),
  ["goal.transition"]: operationWith(input, {
    method: "goal.transition",
    parameters: goalTransitionParametersSchema,
    request: (parameters) => ({ method: "goal.transition", parameters }),
  }),
  ["goal.update"]: operationWith(input, {
    method: "goal.update",
    parameters: goalUpdateParametersSchema,
    request: (parameters) => ({ method: "goal.update", parameters }),
  }),
});

/** The whole change request decodes, before the kernel and its writer lock. */
const decodeChange = (request: GoalRequest) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "frame_invalid",
        "The goal request is invalid.",
      ),
    try: () => decodeGoalRequest(request, isGoalMutationRequest),
  });

/** Runs a decoded change through the kernel for `caller`. */
const callKernel = (
  kernel: GoalKernel,
  caller: GoalCaller,
  request: GoalMutationRequest,
): Effect.Effect<GoalResult, NodeRuntimeError> => {
  const call = {
    authenticate: Effect.succeed(caller),
    input: request.parameters,
  };
  switch (request.method) {
    case "goal.clear":
      return kernelCall(kernel["goal.clear"], call);
    case "goal.mark":
      return kernelCall(kernel["goal.mark"], call);
    case "goal.set":
      return kernelCall(kernel["goal.set"], call);
    case "goal.transition":
      return kernelCall(kernel["goal.transition"], call);
    case "goal.update":
      return kernelCall(kernel["goal.update"], call);
  }
};

/** A change runs through the kernel for the caller named; a read or a pause keeps the store path. */
const executeWith =
  (
    { database, previewProofs, semaphore }: GoalDatabaseInput,
    kernel: GoalKernel,
  ): GoalDatabaseOperations["executeGoalRequest"] =>
  (actorId, request, actingSessionId) =>
    isGoalMutationRequest(request)
      ? Effect.flatMap(decodeChange(request), (decoded) =>
          callKernel(
            kernel,
            actingSessionId === undefined
              ? { actorId }
              : { actingSessionId, actorId },
            decoded,
          ),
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
  const kernel = kernelWith(storage);
  return {
    executeGoalRequest: executeWith(storage, kernel),
    kernel,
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
  };
};
