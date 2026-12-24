import type {
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointCreateResult,
  ExecutionWorktreeCheckpointShowResult,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeReconcileResult,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusResult,
} from "@maiaos/protocol/execution-candidate";
import { Context, type Effect, Layer, Semaphore } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import { checkpoint, checkpointSettlement } from "./checkpoint.js";
import { inspectCreateOutcome } from "./launch-outcomes.js";
import {
  create,
  dispatchPrepared,
  importExisting,
  observeStoredWorktree,
  planRemove,
  remove,
  status,
  type WorktreeRemoveOptions,
} from "./operations.js";
import { reconcile } from "./reconcile.js";
import {
  requireManagedRoot,
  type WorktreeAdapterInput,
  type WorktreeServices,
} from "./worktree-git-adapter.js";
import { branchExists, worktreeListed } from "./worktree-inspection.js";

const worktreeServices = (input: WorktreeAdapterInput): WorktreeServices => ({
  ...input,
  worktreeCommands: Semaphore.makeUnsafe(1),
});

export const makeExecutionWorktreeGitAdapter = (
  input: WorktreeAdapterInput,
) => {
  const services = worktreeServices(input);
  return ExecutionWorktreeGitAdapter.of({
    checkpoint: (parameters) => checkpoint(services, parameters),
    create: (parameters, actorId) => create(services, parameters, actorId),
    import: (parameters) => importExisting(services, parameters),
    planRemove: (workspaceId) => planRemove(services, workspaceId),
    reconcile: (parameters, actorId) =>
      reconcile(services, parameters, actorId),
    remove: (parameters, options) => remove(services, parameters, options),
    showCheckpoint: (checkpointId) =>
      services.database.showExecutionWorktreeCheckpoint(checkpointId),
    status: (workspaceId) => status(services, workspaceId),
  });
};

export class ExecutionWorktreeGitAdapter extends Context.Service<
  ExecutionWorktreeGitAdapter,
  {
    readonly checkpoint: (
      parameters: ExecutionWorktreeCheckpointCreateParameters,
    ) => Effect.Effect<
      ExecutionWorktreeCheckpointCreateResult,
      NodeRuntimeError
    >;
    /** Receipts name `actorId`, the operator when absent. */
    readonly create: (
      parameters: ExecutionWorktreeCreateParameters,
      actorId?: string,
    ) => Effect.Effect<ExecutionWorktreeCreateResult, NodeRuntimeError>;
    readonly import: (
      parameters: ExecutionWorktreeImportParameters,
    ) => Effect.Effect<ExecutionWorktreeImportResult, NodeRuntimeError>;
    readonly planRemove: (
      workspaceId: string,
    ) => Effect.Effect<ExecutionWorktreeRemovePlanResult, NodeRuntimeError>;
    /** Receipts name `actorId`, the operator when absent. */
    readonly reconcile: (
      parameters: ExecutionWorktreeReconcileParameters,
      actorId?: string,
    ) => Effect.Effect<ExecutionWorktreeReconcileResult, NodeRuntimeError>;
    readonly remove: (
      parameters: ExecutionWorktreeRemoveApplyParameters,
      options?: WorktreeRemoveOptions,
    ) => Effect.Effect<ExecutionWorktreeRemoveApplyResult, NodeRuntimeError>;
    readonly showCheckpoint: (
      checkpointId: string,
    ) => Effect.Effect<ExecutionWorktreeCheckpointShowResult, NodeRuntimeError>;
    readonly status: (
      workspaceId: string,
    ) => Effect.Effect<ExecutionWorktreeStatusResult, NodeRuntimeError>;
  }
>()("@maiaos/node/execution/ExecutionWorktreeGitAdapter") {
  static readonly layer = (input: WorktreeAdapterInput) =>
    Layer.succeed(
      ExecutionWorktreeGitAdapter,
      makeExecutionWorktreeGitAdapter(input),
    );
}

export const executionWorktreeGitAdapterInternals = {
  branchExists,
  checkpointSettlement,
  /** Dispatches as the adapter does, with a fresh worktree command slot per call. */
  dispatchPrepared: <
    TResult extends
      | ExecutionWorktreeCreateResult
      | ExecutionWorktreeImportResult
      | ExecutionWorktreeRemoveApplyResult,
  >(
    input: WorktreeAdapterInput,
    prepared: TResult,
  ) => dispatchPrepared(worktreeServices(input), prepared),
  inspectCreateOutcome,
  observeStoredWorktree,
  requireManagedRoot,
  worktreeListed,
} as const;
