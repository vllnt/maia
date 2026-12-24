import type {
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeOperation,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusResult,
} from "@maiaos/protocol/execution-candidate";
import { Effect, Exit } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  executionWorktreeCreateRequestDigest,
  executionWorktreeImportRequestDigest,
  executionWorktreeRemoveRequestDigest,
} from "../request-digest/index.js";
import type {
  ExecutionWorktreeLaunch,
  ExecutionWorktreeSettlement,
  ExecutionWorktreeStoredIdentity,
} from "../storage/index.js";

import {
  createWorktree,
  importWorktree,
  removeWorktree,
} from "./launch-outcomes.js";
import { observePath, type WorktreeServices } from "./worktree-git-adapter.js";
import {
  gitOwner,
  inspectKnownWorktree,
  inspectWorktree,
} from "./worktree-inspection.js";

const executeLaunch = (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
): Effect.Effect<ExecutionWorktreeSettlement> => {
  switch (launch.kind) {
    case "create":
      return createWorktree(services, launch);
    case "import":
      return importWorktree(services, launch);
    case "remove":
      return removeWorktree(services, launch);
  }
};

const resultWithOperation = <
  TResult extends { readonly operation: ExecutionWorktreeOperation },
>(
  result: TResult,
  operation: ExecutionWorktreeOperation,
): TResult => ({ ...result, operation });

const refreshMutationProjection = Effect.fn(
  "ExecutionWorktree.refreshMutationProjection",
)(function* <
  TResult extends ExecutionWorktreeCreateResult | ExecutionWorktreeImportResult,
>(
  services: WorktreeServices,
  prepared: TResult,
  operation: ExecutionWorktreeOperation,
) {
  if (operation.state !== "succeeded") {
    return resultWithOperation(prepared, operation);
  }
  const status = yield* services.database.showExecutionWorktreeStatus(
    operation.workspaceId,
  );
  return {
    ...prepared,
    checkout: status.checkout,
    operation,
    workspace: status.workspace,
  };
});

export const dispatchPrepared = Effect.fn("ExecutionWorktree.dispatchPrepared")(
  function* <
    TResult extends
      | ExecutionWorktreeCreateResult
      | ExecutionWorktreeImportResult
      | ExecutionWorktreeRemoveApplyResult,
  >(
    services: WorktreeServices,
    prepared: TResult,
  ): Effect.fn.Return<TResult, NodeRuntimeError> {
    const claim =
      yield* services.database.claimPreparedExecutionWorktreeOperation(
        prepared.operation.id,
      );
    if (claim.kind !== "claimed") {
      return resultWithOperation(prepared, claim.operation);
    }
    const settlement = yield* executeLaunch(services, claim.launch);
    const operation = yield* services.database.settleExecutionWorktreeOperation(
      prepared.operation.id,
      settlement,
    );
    if ("workspace" in prepared) {
      return (yield* refreshMutationProjection(
        services,
        prepared,
        operation,
      )) as TResult;
    }
    return resultWithOperation(prepared, operation);
  },
);

const settleInterruptedDispatch = (
  services: WorktreeServices,
  operationId: string,
) =>
  services.database
    .settleExecutionWorktreeOperation(operationId, {
      state: "outcome_unknown",
    })
    .pipe(Effect.ignore);

const guardedDispatch = <
  TResult extends
    | ExecutionWorktreeCreateResult
    | ExecutionWorktreeImportResult
    | ExecutionWorktreeRemoveApplyResult,
>(
  services: WorktreeServices,
  prepared: TResult,
): Effect.Effect<TResult, NodeRuntimeError> =>
  Effect.onExit(dispatchPrepared(services, prepared), (exit) =>
    Exit.isSuccess(exit)
      ? Effect.void
      : settleInterruptedDispatch(services, prepared.operation.id),
  );

export const create = Effect.fn("ExecutionWorktree.create")(function* (
  services: WorktreeServices,
  parameters: ExecutionWorktreeCreateParameters,
  actorId?: string,
) {
  const prepared = yield* services.database.prepareExecutionWorktreeCreate({
    ...(actorId === undefined ? {} : { actorId }),
    parameters,
    requestDigest: executionWorktreeCreateRequestDigest(parameters),
  });
  return prepared.operation.state === "prepared"
    ? yield* guardedDispatch(services, prepared)
    : prepared;
});

export const importExisting = Effect.fn("ExecutionWorktree.import")(function* (
  services: WorktreeServices,
  parameters: ExecutionWorktreeImportParameters,
) {
  const identity = yield* inspectWorktree(
    services,
    parameters.rootPath,
    gitOwner(parameters.commandId),
  );
  const prepared = yield* services.database.prepareExecutionWorktreeImport({
    identity,
    parameters,
    requestDigest: executionWorktreeImportRequestDigest(parameters),
  });
  return prepared.operation.state === "prepared"
    ? yield* guardedDispatch(services, prepared)
    : prepared;
});

const storedPathLifecycle = (
  stored: ExecutionWorktreeStoredIdentity,
  path: Effect.Success<ReturnType<typeof observePath>>,
): "missing" | "moved" | "ready" => {
  if (path.state === "missing") return "missing";
  if (
    path.metadata.dev !== stored.rootIdentity.device ||
    path.metadata.ino !== stored.rootIdentity.inode
  ) {
    return "moved";
  }
  return "ready";
};

const inspectStoredObservation = Effect.fn(
  "ExecutionWorktree.inspectStoredObservation",
)(function* (
  services: WorktreeServices,
  stored: ExecutionWorktreeStoredIdentity,
) {
  const inspected = yield* Effect.result(
    inspectKnownWorktree(
      services,
      stored,
      gitOwner(stored.instanceId, stored.workspaceId),
    ),
  );
  if (inspected._tag === "Success") {
    return { identity: inspected.success, state: "ready" } as const;
  }
  if (inspected.failure.code === "repository_invalid") {
    return { state: "moved" } as const;
  }
  return yield* Effect.fail(inspected.failure);
});

export const observeStoredWorktree = Effect.fn(
  "ExecutionWorktree.observeStored",
)(function* (services: WorktreeServices, workspaceId: string) {
  const stored =
    yield* services.database.readExecutionWorktreeIdentity(workspaceId);
  if (stored.lifecycleState !== "ready") return stored;
  const lifecycle = storedPathLifecycle(
    stored,
    yield* observePath(stored.rootPath),
  );
  const observation =
    lifecycle === "ready"
      ? yield* inspectStoredObservation(services, stored)
      : ({ state: lifecycle } as const);
  return yield* services.database.recordExecutionWorktreeObservation(
    workspaceId,
    observation,
  );
});

export const status = Effect.fn("ExecutionWorktree.status")(function* (
  services: WorktreeServices,
  workspaceId: string,
): Effect.fn.Return<ExecutionWorktreeStatusResult, NodeRuntimeError> {
  const current =
    yield* services.database.showExecutionWorktreeStatus(workspaceId);
  if (current.instance !== undefined) {
    yield* observeStoredWorktree(services, workspaceId);
  }
  return yield* services.database.showExecutionWorktreeStatus(workspaceId);
});

export const planRemove = Effect.fn("ExecutionWorktree.planRemove")(function* (
  services: WorktreeServices,
  workspaceId: string,
): Effect.fn.Return<ExecutionWorktreeRemovePlanResult, NodeRuntimeError> {
  yield* observeStoredWorktree(services, workspaceId);
  return yield* services.database.planExecutionWorktreeRemove(workspaceId);
});

/** `unreferencedOnly` keeps the checkout when a Session uses the Workspace, checked as the removal commits. */
export type WorktreeRemoveOptions = { readonly unreferencedOnly?: boolean };

export const remove = Effect.fn("ExecutionWorktree.remove")(function* (
  services: WorktreeServices,
  parameters: ExecutionWorktreeRemoveApplyParameters,
  options: WorktreeRemoveOptions = {},
) {
  const prepared = yield* services.database.prepareExecutionWorktreeRemove({
    parameters,
    requestDigest: executionWorktreeRemoveRequestDigest(parameters),
    ...(options.unreferencedOnly === true ? { unreferencedOnly: true } : {}),
  });
  return prepared.operation.state === "prepared"
    ? yield* guardedDispatch(services, prepared)
    : prepared;
});
