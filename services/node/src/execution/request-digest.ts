import { createHash } from "node:crypto";

import type { WorkspaceExecutionConfigureParameters } from "@maiaos/protocol";
import type {
  ExecutionCommandRunParameters,
  ExecutionFileReadParameters,
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeRemoveApplyParameters,
} from "@maiaos/protocol/execution-candidate";

export const executionCommandRunRequestDigest = (
  parameters: ExecutionCommandRunParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "execution.command.run",
        parameters.commandId,
        parameters.instanceId,
        parameters.expectedRevision,
        parameters.executable,
        parameters.argv,
      ]),
    )
    .digest("hex");

export const executionFileReadRequestDigest = (
  parameters: ExecutionFileReadParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "execution.file.read",
        parameters.commandId,
        parameters.instanceId,
        parameters.expectedRevision,
        parameters.relativePath,
      ]),
    )
    .digest("hex");

const executionWorktreeDigest = (
  method: string,
  values: readonly unknown[],
): string =>
  createHash("sha256")
    .update(JSON.stringify([method, ...values]))
    .digest("hex");

/** A requested branch joins the digest when present, so earlier commands keep theirs. */
export const executionWorktreeCreateRequestDigest = (
  parameters: ExecutionWorktreeCreateParameters,
): string =>
  executionWorktreeDigest("execution.worktree.create", [
    parameters.baseRevision,
    parameters.commandId,
    parameters.expectedProjectRevision,
    parameters.kind,
    parameters.projectId,
    parameters.repositoryId,
    ...(parameters.branch === undefined ? [] : [parameters.branch]),
  ]);

export const executionWorktreeImportRequestDigest = (
  parameters: ExecutionWorktreeImportParameters,
): string =>
  executionWorktreeDigest("execution.worktree.import", [
    parameters.commandId,
    parameters.expectedProjectRevision,
    parameters.kind,
    parameters.projectId,
    parameters.repositoryId,
    parameters.rootPath,
  ]);

export const executionWorktreeReconcileRequestDigest = (
  parameters: ExecutionWorktreeReconcileParameters,
): string =>
  executionWorktreeDigest("execution.worktree.reconcile", [
    parameters.commandId,
    parameters.expectedOperationRevision,
    parameters.operationId,
  ]);

export const executionWorktreeRemoveRequestDigest = (
  parameters: ExecutionWorktreeRemoveApplyParameters,
): string =>
  executionWorktreeDigest("execution.worktree.remove.apply", [
    parameters.commandId,
    parameters.expectedWorkspaceRevision,
    parameters.planDigest,
    parameters.planId,
    parameters.workspaceId,
  ]);

export const executionWorktreeCheckpointRequestDigest = (
  parameters: ExecutionWorktreeCheckpointCreateParameters,
): string =>
  executionWorktreeDigest("execution.checkpoint.create", [
    parameters.commandId,
    parameters.expectedInstanceRevision,
    parameters.instanceId,
  ]);

export const workspaceExecutionRequestDigest = (
  parameters: WorkspaceExecutionConfigureParameters,
): string => {
  const canonical =
    parameters.operation === "clear"
      ? [
          "workspace.execution.configure",
          parameters.commandId,
          parameters.expectedRevision,
          parameters.operation,
          parameters.workspaceId,
        ]
      : [
          "workspace.execution.configure",
          parameters.commandId,
          parameters.expectedRevision,
          parameters.operation,
          parameters.workspaceId,
          parameters.selection.kind,
          parameters.selection.id,
        ];
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
};
