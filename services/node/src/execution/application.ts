import type {
  ExecutionCatalogGetResult,
  LocalNodeRequestPayload,
  WorkspaceExecutionConfigureResult,
  WorkspaceExecutionShowResult,
} from "@maiaos/protocol";
import type {
  ExecutionCommandRunResult,
  ExecutionFileReadResult,
  ExecutionPlacementCreateResult,
  ExecutionPlacementShowResult,
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowResult,
  ExecutionWorktreeSuccessResult,
} from "@maiaos/protocol/execution-candidate";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { ExecutionCommandRunner } from "./command-runner/index.js";
import type { ExecutionFileReader } from "./file-reader/index.js";
import { ExecutionSelection } from "./service.js";
import type { ExecutionWorktreeGitAdapter } from "./worktree-git-adapter/index.js";

export type ExecutionRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "execution.catalog.get"
      | "execution.checkpoint.create"
      | "execution.checkpoint.show"
      | "execution.command.run"
      | "execution.file.read"
      | "execution.placement.create"
      | "execution.placement.show"
      | "execution.relocation.apply"
      | "execution.relocation.plan"
      | "execution.relocation.reconcile"
      | "execution.relocation.show"
      | "execution.worktree.create"
      | "execution.worktree.import"
      | "execution.worktree.reconcile"
      | "execution.worktree.remove.apply"
      | "execution.worktree.remove.plan"
      | "execution.worktree.status"
      | "workspace.execution.configure"
      | "workspace.execution.show";
  }
>;

type PlacementApplication = {
  readonly createExecutionPlacement: (
    input: Extract<
      ExecutionRequest,
      { readonly method: "execution.placement.create" }
    >["parameters"],
  ) => Effect.Effect<ExecutionPlacementCreateResult, NodeRuntimeError>;
  readonly showExecutionPlacement: (
    input: Extract<
      ExecutionRequest,
      { readonly method: "execution.placement.show" }
    >["parameters"],
  ) => Effect.Effect<ExecutionPlacementShowResult, NodeRuntimeError>;
};

type RelocationApplication = {
  readonly applyExecutionRelocation: (
    input: Extract<
      ExecutionRequest,
      { readonly method: "execution.relocation.apply" }
    >["parameters"],
  ) => Effect.Effect<ExecutionRelocationApplyResult, NodeRuntimeError>;
  readonly planExecutionRelocation: (
    input: Extract<
      ExecutionRequest,
      { readonly method: "execution.relocation.plan" }
    >["parameters"],
  ) => Effect.Effect<ExecutionRelocationPlanResult, NodeRuntimeError>;
  readonly reconcileExecutionRelocation: (
    input: Extract<
      ExecutionRequest,
      { readonly method: "execution.relocation.reconcile" }
    >["parameters"],
  ) => Effect.Effect<ExecutionRelocationReconcileResult, NodeRuntimeError>;
  readonly showExecutionRelocation: (
    input: Extract<
      ExecutionRequest,
      { readonly method: "execution.relocation.show" }
    >["parameters"],
  ) => Effect.Effect<ExecutionRelocationShowResult, NodeRuntimeError>;
};

type ExecutionCandidateServices = {
  readonly command?: ExecutionCommandRunner["Service"];
  readonly fileReader?: ExecutionFileReader["Service"];
  readonly placement?: PlacementApplication;
  readonly relocation?: RelocationApplication;
  readonly worktree?: ExecutionWorktreeGitAdapter["Service"];
};

const executeCommandRequest = (
  commandRunner: ExecutionCommandRunner["Service"] | undefined,
  request: Extract<
    ExecutionRequest,
    { readonly method: "execution.command.run" }
  >,
) =>
  commandRunner === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Execution commands are not source-enabled by this node.",
        ),
      )
    : commandRunner.run(request.parameters);

const executeFileReadRequest = (
  fileReader: ExecutionFileReader["Service"] | undefined,
  request: Extract<
    ExecutionRequest,
    { readonly method: "execution.file.read" }
  >,
) =>
  fileReader === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Execution file reads are not source-enabled by this node.",
        ),
      )
    : fileReader.read(request.parameters);

const executePlacementRequest = (
  placement: PlacementApplication | undefined,
  request: Extract<
    ExecutionRequest,
    {
      readonly method:
        "execution.placement.create" | "execution.placement.show";
    }
  >,
) => {
  if (placement === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "Execution placement is not source-enabled by this node.",
      ),
    );
  return request.method === "execution.placement.create"
    ? placement.createExecutionPlacement(request.parameters)
    : placement.showExecutionPlacement(request.parameters);
};

type RelocationRequest = Extract<
  ExecutionRequest,
  { readonly method: `execution.relocation.${string}` }
>;

const executeRelocationRequest = (
  relocation: RelocationApplication | undefined,
  request: RelocationRequest,
) => {
  if (relocation === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "Execution relocation is not source-enabled by this node.",
      ),
    );
  switch (request.method) {
    case "execution.relocation.apply":
      return relocation.applyExecutionRelocation(request.parameters);
    case "execution.relocation.plan":
      return relocation.planExecutionRelocation(request.parameters);
    case "execution.relocation.reconcile":
      return relocation.reconcileExecutionRelocation(request.parameters);
    case "execution.relocation.show":
      return relocation.showExecutionRelocation(request.parameters);
  }
};

type WorktreeRequest = Extract<
  ExecutionRequest,
  {
    readonly method:
      | "execution.checkpoint.create"
      | "execution.checkpoint.show"
      | `execution.worktree.${string}`;
  }
>;

const isWorktreeRequest = (
  request: ExecutionRequest,
): request is WorktreeRequest =>
  request.method === "execution.checkpoint.create" ||
  request.method === "execution.checkpoint.show" ||
  request.method.startsWith("execution.worktree.");

const executeCheckpointRequest = (
  worktree: ExecutionWorktreeGitAdapter["Service"],
  request: Extract<
    WorktreeRequest,
    { readonly method: `execution.checkpoint.${string}` }
  >,
) =>
  request.method === "execution.checkpoint.create"
    ? worktree.checkpoint(request.parameters)
    : worktree.showCheckpoint(request.parameters.checkpointId);

const executeGitWorktreeRequest = (
  worktree: ExecutionWorktreeGitAdapter["Service"],
  request: Extract<
    WorktreeRequest,
    { readonly method: `execution.worktree.${string}` }
  >,
) => {
  switch (request.method) {
    case "execution.worktree.create":
      return worktree.create(request.parameters);
    case "execution.worktree.import":
      return worktree.import(request.parameters);
    case "execution.worktree.reconcile":
      return worktree.reconcile(request.parameters);
    case "execution.worktree.remove.apply":
      return worktree.remove(request.parameters);
    case "execution.worktree.remove.plan":
      return worktree.planRemove(request.parameters.workspaceId);
    case "execution.worktree.status":
      return worktree.status(request.parameters.workspaceId);
  }
};

const executeWorktreeRequest = (
  worktree: ExecutionWorktreeGitAdapter["Service"] | undefined,
  request: WorktreeRequest,
) => {
  if (worktree === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "Execution worktrees are not source-enabled by this node.",
      ),
    );
  return request.method.startsWith("execution.checkpoint.")
    ? executeCheckpointRequest(
        worktree,
        request as Extract<
          WorktreeRequest,
          { readonly method: `execution.checkpoint.${string}` }
        >,
      )
    : executeGitWorktreeRequest(
        worktree,
        request as Extract<
          WorktreeRequest,
          { readonly method: `execution.worktree.${string}` }
        >,
      );
};

export type ExecutionRequestResult =
  | ExecutionCatalogGetResult
  | ExecutionCommandRunResult
  | ExecutionFileReadResult
  | ExecutionPlacementCreateResult
  | ExecutionPlacementShowResult
  | ExecutionRelocationApplyResult
  | ExecutionRelocationPlanResult
  | ExecutionRelocationReconcileResult
  | ExecutionRelocationShowResult
  | ExecutionWorktreeSuccessResult
  | WorkspaceExecutionConfigureResult
  | WorkspaceExecutionShowResult;

const executeCoreExecutionRequest = (
  request: Exclude<ExecutionRequest, RelocationRequest | WorktreeRequest>,
  candidates: ExecutionCandidateServices,
  execution: ExecutionSelection["Service"],
) => {
  switch (request.method) {
    case "execution.catalog.get":
      return execution.catalog();
    case "execution.command.run":
      return executeCommandRequest(candidates.command, request);
    case "execution.file.read":
      return executeFileReadRequest(candidates.fileReader, request);
    case "execution.placement.create":
    case "execution.placement.show":
      return executePlacementRequest(candidates.placement, request);
    case "workspace.execution.configure":
      return execution.configureWorkspace(request.parameters);
    case "workspace.execution.show":
      return execution.showWorkspace(request.parameters.workspaceId);
  }
};

export const executeExecutionRequest = Effect.fn(
  "ExecutionSelection.executeRequest",
)(function* (
  request: ExecutionRequest,
  candidates: ExecutionCandidateServices = {},
): Effect.fn.Return<
  ExecutionRequestResult,
  NodeRuntimeError,
  ExecutionSelection
> {
  const execution = yield* ExecutionSelection;
  if (isWorktreeRequest(request))
    return yield* executeWorktreeRequest(candidates.worktree, request);
  if (request.method.startsWith("execution.relocation."))
    return yield* executeRelocationRequest(
      candidates.relocation,
      request as RelocationRequest,
    );
  return yield* executeCoreExecutionRequest(
    request as Exclude<ExecutionRequest, RelocationRequest | WorktreeRequest>,
    candidates,
    execution,
  );
});
