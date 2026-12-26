import { createHash } from "node:crypto";

import {
  type ExecutionWorktreeRemoveApplyParameters,
  executionWorktreeRemoveApplyParametersSchema,
  type ExecutionWorktreeRemoveApplyResult,
  executionWorktreeRemoveApplyResultSchema,
  type ExecutionWorktreeRemoveBlocker,
  type ExecutionWorktreeRemovePlanResult,
  executionWorktreeRemovePlanResultSchema,
} from "@maiaos/protocol/execution-candidate";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { repositoryPathKey } from "../../../project-workspace/repository/index.js";
import { showWorkspace } from "../../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import {
  hasActiveInstanceOperation,
  hasActiveSession,
  hasPlacement,
  requireUnreferencedWorkspace,
} from "../placement-database-operations/index.js";

import {
  primaryCheckout,
  readExecutionWorktreeOperation,
  readIdentity,
  requireWorktreeInstance,
} from "./queries.js";
import {
  ACTOR_ID,
  type IdentityRow,
  newId,
  operationIdFromCommand,
  WORKSPACE_AGGREGATE,
  type WorktreeOperationDatabase,
} from "./records.js";

const identityBlockers = (
  identity: IdentityRow,
): ExecutionWorktreeRemoveBlocker[] => {
  const blockers: ExecutionWorktreeRemoveBlocker[] = [];
  if (identity.dirty === 1n) blockers.push("worktree_dirty");
  if (identity.lifecycleState === "missing") blockers.push("worktree_missing");
  if (identity.lifecycleState === "moved") blockers.push("worktree_moved");
  if (identity.lifecycleState !== "ready" && blockers.length === 0)
    blockers.push("worktree_moved");
  return blockers;
};

const removeBlockers = (
  database: WorktreeOperationDatabase,
  identity: IdentityRow,
): readonly ExecutionWorktreeRemoveBlocker[] => {
  const blockers = identityBlockers(identity);
  if (hasActiveSession(database, identity.workspaceId))
    blockers.push("session_active");
  if (hasPlacement(database, identity.workspaceId))
    blockers.push("placement_active");
  if (hasActiveInstanceOperation(database, identity.instanceId))
    blockers.push("execution_operation_active");
  return blockers;
};

const removalPlanValue = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
): ExecutionWorktreeRemovePlanResult["plan"] => {
  const identity = readIdentity(database, workspaceId);
  const workspace = showWorkspace(database, workspaceId).workspace;
  const checkout = primaryCheckout(database, workspaceId);
  const instance = requireWorktreeInstance(database, workspaceId);
  const blockers = removeBlockers(database, identity);
  const material = {
    blockers,
    checkoutId: checkout.id,
    checkoutRevision: checkout.revision,
    instanceId: instance.id,
    instanceRevision: instance.revision,
    workspaceId,
    workspaceRevision: workspace.revision,
  };
  const digest = `sha256:${createHash("sha256")
    .update(JSON.stringify(material))
    .digest("hex")}`;
  return {
    ...material,
    digest,
    eligible: blockers.length === 0,
    id: `plan_worktree_remove_${digest.slice(-24)}`,
  };
};

export const planExecutionWorktreeRemove = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
): ExecutionWorktreeRemovePlanResult =>
  executionWorktreeRemovePlanResultSchema.parse({
    method: "execution.worktree.remove.plan",
    plan: removalPlanValue(database, workspaceId),
  });

const removeResultFromCommand = (
  database: WorktreeOperationDatabase,
  commandId: string,
  result: PersistedCommandResult,
): ExecutionWorktreeRemoveApplyResult =>
  executionWorktreeRemoveApplyResultSchema.parse({
    delivery: result.duplicate ? "duplicate" : "new",
    method: "execution.worktree.remove.apply",
    operation: readExecutionWorktreeOperation(
      database,
      operationIdFromCommand(result),
    ),
    receipt: commandReceiptFromPersisted(commandId, result),
  });

type PrepareRemoveInput = {
  readonly parameters: ExecutionWorktreeRemoveApplyParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
  /** Refuses the removal in the same transaction when any Session, in any state, uses the Workspace. */
  readonly unreferencedOnly?: boolean;
};

const requireCurrentRemovePlan = (
  database: WorktreeOperationDatabase,
  parameters: ExecutionWorktreeRemoveApplyParameters,
): void => {
  const plan = removalPlanValue(database, parameters.workspaceId);
  if (
    plan.eligible &&
    plan.id === parameters.planId &&
    plan.digest === parameters.planDigest &&
    plan.workspaceRevision === parameters.expectedWorkspaceRevision
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree removal plan is blocked or changed.",
    true,
  );
};

const removalCommand = (
  parameters: ExecutionWorktreeRemoveApplyParameters,
  operationId: string,
  requestDigest: string,
) => ({
  actorId: ACTOR_ID,
  aggregateId: parameters.workspaceId,
  aggregateType: WORKSPACE_AGGREGATE,
  commandId: parameters.commandId,
  eventPayloadJson: JSON.stringify({ operationId }),
  eventType: "execution.worktree.remove.prepared",
  expectedRevision: BigInt(parameters.expectedWorkspaceRevision),
  method: "execution.worktree.remove.apply",
  requestDigest,
  resultJson: JSON.stringify({ operationId }),
  targetId: parameters.workspaceId,
  targetType: WORKSPACE_AGGREGATE,
});

const markRemovalRows = (input: {
  readonly checkoutId: string;
  readonly database: WorktreeOperationDatabase;
  readonly parameters: ExecutionWorktreeRemoveApplyParameters;
  readonly receiptRevision: string;
  readonly recordedAt: string;
}): void => {
  input.database
    .prepare(
      `UPDATE workspaces SET state = 'removing', revision = ?, updated_at = ?
       WHERE workspace_id = ? AND revision = ? AND state = 'ready'`,
    )
    .run(
      BigInt(input.receiptRevision),
      input.recordedAt,
      input.parameters.workspaceId,
      BigInt(input.parameters.expectedWorkspaceRevision),
    );
  input.database
    .prepare(
      `UPDATE workspace_checkouts SET state = 'removing',
       revision = revision + 1, updated_at = ?
       WHERE checkout_id = ? AND state = 'ready'`,
    )
    .run(input.recordedAt, input.checkoutId);
};

const markRemovalIdentity = (input: {
  readonly database: WorktreeOperationDatabase;
  readonly recordedAt: string;
  readonly workspaceId: string;
}): void => {
  input.database
    .prepare(
      `UPDATE execution_worktree_identities SET lifecycle_state = 'removing',
       revision = revision + 1, observed_at = ?, updated_at = ?
       WHERE workspace_id = ? AND lifecycle_state = 'ready'`,
    )
    .run(input.recordedAt, input.recordedAt, input.workspaceId);
};

const removeOperationValues = (input: {
  readonly identity: IdentityRow;
  readonly operationId: string;
  readonly parameters: ExecutionWorktreeRemoveApplyParameters;
  readonly projectId: string;
  readonly receiptRevision: string;
  readonly recordedAt: string;
}) =>
  [
    input.operationId,
    input.parameters.commandId,
    input.parameters.workspaceId,
    BigInt(input.receiptRevision),
    input.identity.checkoutId,
    input.identity.repositoryId,
    input.identity.instanceId,
    input.projectId,
    input.identity.rootPath,
    repositoryPathKey(input.identity.rootPath),
    input.identity.branch,
    input.identity.baseRevision,
    input.identity.ownershipKind,
    input.identity.gitCommonDirectory,
    input.identity.gitCommonDevice,
    input.identity.gitCommonInode,
    input.recordedAt,
    input.recordedAt,
  ] as const;

const insertRemoveOperation = (input: {
  readonly database: WorktreeOperationDatabase;
  readonly identity: IdentityRow;
  readonly operationId: string;
  readonly parameters: ExecutionWorktreeRemoveApplyParameters;
  readonly receiptRevision: string;
  readonly recordedAt: string;
}): void => {
  const projectId = showWorkspace(input.database, input.parameters.workspaceId)
    .workspace.projectId;
  input.database
    .prepare(
      `INSERT INTO execution_worktree_operations(
        operation_id, command_id, operation_kind, workspace_id,
        workspace_revision, checkout_id, repository_id, instance_id,
        project_id, planned_path, planned_path_key, branch, base_revision,
        ownership_kind, expected_git_common_directory,
        expected_git_common_device, expected_git_common_inode, state,
        cleanup_state, failure_reason, revision, created_at, updated_at
      ) VALUES (?, ?, 'remove', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        'prepared', 'pending', NULL, 1, ?, ?)`,
    )
    .run(...removeOperationValues({ ...input, projectId }));
};

const prepareRemovalMutation = (input: {
  readonly database: WorktreeOperationDatabase;
  readonly identity: IdentityRow;
  readonly operationId: string;
  readonly parameters: ExecutionWorktreeRemoveApplyParameters;
  readonly receiptRevision: string;
  readonly recordedAt: string;
}): void => {
  markRemovalRows({ ...input, checkoutId: input.identity.checkoutId });
  markRemovalIdentity({
    database: input.database,
    recordedAt: input.recordedAt,
    workspaceId: input.parameters.workspaceId,
  });
  insertRemoveOperation(input);
};

const replayRemoval = (
  database: WorktreeOperationDatabase,
  parameters: ExecutionWorktreeRemoveApplyParameters,
  requestDigest: string,
): ExecutionWorktreeRemoveApplyResult | undefined => {
  const existing = findPersistedCommand(database, {
    actorId: ACTOR_ID,
    commandId: parameters.commandId,
    method: "execution.worktree.remove.apply",
    requestDigest,
  });
  return existing === undefined
    ? undefined
    : removeResultFromCommand(database, parameters.commandId, existing);
};

const commitPreparedRemoval = (
  database: WorktreeOperationDatabase,
  input: PrepareRemoveInput,
  parameters: ExecutionWorktreeRemoveApplyParameters,
): PersistedCommandResult => {
  const identity = readIdentity(database, parameters.workspaceId);
  const operationId = newId("operation");
  return commitCommandWithReceiptMutation({
    database,
    input: removalCommand(parameters, operationId, input.requestDigest),
    mutateAfterReceipt: (receipt) => {
      prepareRemovalMutation({
        database,
        identity,
        operationId,
        parameters,
        receiptRevision: receipt.aggregateRevision,
        recordedAt: input.recordedAt,
      });
    },
    receiptId: newId("receipt"),
    recordedAt: input.recordedAt,
  });
};

export const prepareExecutionWorktreeRemove = (
  database: WorktreeOperationDatabase,
  rawInput: PrepareRemoveInput,
): ExecutionWorktreeRemoveApplyResult => {
  const parameters = executionWorktreeRemoveApplyParametersSchema.parse(
    rawInput.parameters,
  );
  const replay = replayRemoval(database, parameters, rawInput.requestDigest);
  if (replay !== undefined) return replay;
  requireCurrentRemovePlan(database, parameters);
  if (rawInput.unreferencedOnly === true)
    requireUnreferencedWorkspace(database, parameters.workspaceId);
  const result = commitPreparedRemoval(database, rawInput, parameters);
  return removeResultFromCommand(database, parameters.commandId, result);
};
