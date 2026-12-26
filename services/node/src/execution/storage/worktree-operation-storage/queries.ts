import {
  type ExecutionWorktreeInstance,
  type ExecutionWorktreeOperation,
  type ExecutionWorktreeStatusResult,
  executionWorktreeStatusResultSchema,
  LOCAL_WORKTREE_PROFILE_ID,
  LOCAL_WORKTREE_VARIANT,
} from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { requireActiveProject } from "../../../hold/index.js";
import { showWorkspace } from "../../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  decodeIdentityRow,
  decodeLaunch,
  decodeLaunchRow,
  decodeRepositoryAuthorityRow,
  type ExecutionWorktreeLaunch,
  type IdentityRow,
  instanceRevisionRowSchema,
  operationSelect,
  type RepositoryAuthorityRow,
  statementWithBigInts,
  toOperation,
  toWorktreeInstance,
  type WorktreeOperationDatabase,
} from "./records.js";

export const readExecutionWorktreeOperation = (
  database: WorktreeOperationDatabase,
  operationId: string,
): ExecutionWorktreeOperation => {
  const row = statementWithBigInts(
    database,
    `${operationSelect} WHERE operation_id = ?`,
  ).get(operationId);
  if (row !== undefined) return toOperation(row);
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The execution worktree operation was not found.",
  );
};

const readLatestOperation = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
): ExecutionWorktreeOperation => {
  const row = statementWithBigInts(
    database,
    `${operationSelect} WHERE workspace_id = ? ORDER BY sequence DESC LIMIT 1`,
  ).get(workspaceId);
  if (row !== undefined) return toOperation(row);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The worktree Workspace has no lifecycle operation.",
  );
};

const readWorktreeInstance = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
): ExecutionWorktreeInstance | undefined => {
  const statement = statementWithBigInts(
    database,
    `SELECT instance_id AS id, revision FROM execution_instances
     WHERE workspace_id = ? AND profile_id = ?`,
  );
  const row = statement.get(workspaceId, LOCAL_WORKTREE_PROFILE_ID);
  return row === undefined ? undefined : toWorktreeInstance(row, workspaceId);
};

export const requireWorktreeInstance = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
): ExecutionWorktreeInstance => {
  const instance = readWorktreeInstance(database, workspaceId);
  if (instance !== undefined) return instance;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The worktree removal instance is missing.",
  );
};

export const primaryCheckout = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
) => {
  const result = showWorkspace(database, workspaceId);
  const checkout = result.checkouts.find((item) => item.role === "primary");
  if (checkout?.mode === "git-worktree") return checkout;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The worktree Workspace has no primary Git worktree checkout.",
  );
};

export const showExecutionWorktreeStatus = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
): ExecutionWorktreeStatusResult => {
  const workspace = showWorkspace(database, workspaceId).workspace;
  return executionWorktreeStatusResultSchema.parse({
    checkout: primaryCheckout(database, workspaceId),
    ...(readWorktreeInstance(database, workspaceId) === undefined
      ? {}
      : { instance: readWorktreeInstance(database, workspaceId) }),
    latestOperation: readLatestOperation(database, workspaceId),
    method: "execution.worktree.status",
    trust: "trusted_worktree",
    variant: LOCAL_WORKTREE_VARIANT,
    workspace,
  });
};

const readRepositoryAuthority = (
  database: WorktreeOperationDatabase,
  repositoryId: string,
): RepositoryAuthorityRow => {
  const row = statementWithBigInts(
    database,
    `SELECT repository.project_id AS projectId,
       project.revision AS projectRevision,
       repository.root_path AS rootPath,
       repository.git_common_directory AS gitCommonDirectory,
       repository.git_common_device AS gitCommonDevice,
       repository.git_common_inode AS gitCommonInode
     FROM repositories AS repository
     JOIN projects AS project ON project.project_id = repository.project_id
     WHERE repository.repository_id = ?`,
  ).get(repositoryId);
  if (row !== undefined) return decodeRepositoryAuthorityRow(row);
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The worktree repository was not found.",
  );
};

export const requireRepositoryAuthority = (
  database: WorktreeOperationDatabase,
  input: {
    readonly expectedProjectRevision: string;
    readonly projectId: string;
    readonly repositoryId: string;
  },
): RepositoryAuthorityRow => {
  const authority = readRepositoryAuthority(database, input.repositoryId);
  if (
    authority.projectId === input.projectId &&
    authority.projectRevision.toString() === input.expectedProjectRevision
  ) {
    requireActiveProject(database, authority.projectId);
    return authority;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree Project or repository changed before preparation.",
    true,
  );
};

const readLaunchRow = (
  database: WorktreeOperationDatabase,
  operationId: string,
) => {
  const row = database
    .prepare(
      `SELECT operation.operation_kind AS kind,
       operation.project_id AS projectId,
       operation.planned_path AS plannedPath, operation.branch,
       operation.base_revision AS baseRevision,
       operation.ownership_kind AS ownershipKind,
       operation.expected_git_common_directory AS expectedGitCommonDirectory,
       operation.expected_git_common_device AS expectedGitCommonDevice,
       operation.expected_git_common_inode AS expectedGitCommonInode,
       repository.root_path AS repositoryRootPath,
       repository.root_device AS repositoryRootDevice,
       repository.root_inode AS repositoryRootInode
       FROM execution_worktree_operations AS operation
       JOIN repositories AS repository
         ON repository.repository_id = operation.repository_id
       WHERE operation.operation_id = ?`,
    )
    .get(operationId);
  if (row !== undefined) return decodeLaunchRow(row);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The worktree launch record is missing.",
  );
};

export const readLaunch = (
  database: WorktreeOperationDatabase,
  operationId: string,
): Omit<ExecutionWorktreeLaunch, "operation"> =>
  decodeLaunch(readLaunchRow(database, operationId));

export const readExecutionWorktreeLaunch = (
  database: WorktreeOperationDatabase,
  operationId: string,
): ExecutionWorktreeLaunch => ({
  ...readLaunch(database, operationId),
  operation: readExecutionWorktreeOperation(database, operationId),
});

export const readWorkspaceAggregateRevision = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
): bigint => {
  const row = statementWithBigInts(
    database,
    `SELECT revision FROM aggregate_revisions
     WHERE aggregate_type = 'workspace' AND aggregate_id = ?`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The worktree Workspace aggregate revision is missing.",
    );
  }
  return Schema.decodeUnknownSync(instanceRevisionRowSchema)(row).revision;
};

export const readIdentity = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
): IdentityRow => {
  const row = statementWithBigInts(
    database,
    `SELECT checkout_id AS checkoutId, workspace_id AS workspaceId,
     repository_id AS repositoryId, instance_id AS instanceId,
     root_path AS rootPath, root_device AS rootDevice, root_inode AS rootInode,
     git_directory AS gitDirectory,
     git_directory_device AS gitDirectoryDevice,
     git_directory_inode AS gitDirectoryInode,
     git_common_directory AS gitCommonDirectory,
     git_common_device AS gitCommonDevice,
     git_common_inode AS gitCommonInode, branch,
     base_revision AS baseRevision, head_revision AS headRevision, dirty,
     ownership_kind AS ownershipKind, lifecycle_state AS lifecycleState
     FROM execution_worktree_identities WHERE workspace_id = ?`,
  ).get(workspaceId);
  if (row !== undefined) return decodeIdentityRow(row);
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree identity is unavailable.",
  );
};
