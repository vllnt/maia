import { LOCAL_HOST_PROVIDER_ID } from "@maiaos/protocol";
import {
  type ExecutionWorktreeOperation,
  LOCAL_WORKTREE_PROFILE_ID,
} from "@maiaos/protocol/execution-candidate";

import { repositoryPathKey } from "../../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import { transitionWorktreeOperation } from "./claim.js";
import { readExecutionWorktreeOperation, readLaunch } from "./queries.js";
import {
  type ExecutionWorktreeLaunch,
  type ExecutionWorktreeSettlement,
  newId,
  nullValue,
  type SettledWorktreeIdentity,
  type WorktreeOperationDatabase,
} from "./records.js";

const requireSettledIdentity = (
  launch: Omit<ExecutionWorktreeLaunch, "operation">,
  identity: SettledWorktreeIdentity,
): void => {
  if (
    identity.rootPath !== launch.plannedPath ||
    identity.branch !== launch.branch ||
    identity.gitCommonDirectory !== launch.expectedGitCommonDirectory ||
    identity.gitCommonDirectoryIdentity.device !==
      launch.expectedGitCommonDirectoryIdentity.device ||
    identity.gitCommonDirectoryIdentity.inode !==
      launch.expectedGitCommonDirectoryIdentity.inode
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The settled worktree identity differs from its prepared authority.",
    );
  }
};

type InsertWorktreeInstanceInput = {
  readonly current: ExecutionWorktreeOperation;
  readonly database: WorktreeOperationDatabase;
  readonly identity: SettledWorktreeIdentity;
  readonly launch: Omit<ExecutionWorktreeLaunch, "operation">;
  readonly recordedAt: string;
};

const insertInstanceRow = (
  input: InsertWorktreeInstanceInput,
  instanceId: string,
): void => {
  input.database
    .prepare(
      `INSERT INTO execution_instances(
        instance_id, workspace_id, checkout_id, root_path, profile_id,
        provider_id, state, unavailable_reason, revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'folder-bound',
        'registered_workspace_folder', 1, ?, ?)`,
    )
    .run(
      instanceId,
      input.current.workspaceId,
      input.current.checkoutId,
      input.identity.rootPath,
      LOCAL_WORKTREE_PROFILE_ID,
      LOCAL_HOST_PROVIDER_ID,
      input.recordedAt,
      input.recordedAt,
    );
};

const identityInsertValues = (
  input: InsertWorktreeInstanceInput,
  instanceId: string,
) =>
  [
    input.current.checkoutId,
    input.current.workspaceId,
    input.current.repositoryId,
    instanceId,
    input.identity.rootPath,
    repositoryPathKey(input.identity.rootPath),
    input.identity.rootIdentity.device.toString(),
    input.identity.rootIdentity.inode.toString(),
    input.identity.gitDirectory,
    repositoryPathKey(input.identity.gitDirectory),
    input.identity.gitDirectoryIdentity.device.toString(),
    input.identity.gitDirectoryIdentity.inode.toString(),
    input.identity.gitCommonDirectory,
    input.identity.gitCommonDirectoryIdentity.device.toString(),
    input.identity.gitCommonDirectoryIdentity.inode.toString(),
    input.identity.branch,
    input.launch.baseRevision,
    input.identity.headRevision,
    input.identity.dirty ? 1 : 0,
    input.launch.ownershipKind,
    input.recordedAt,
    input.recordedAt,
    input.recordedAt,
  ] as const;

const insertIdentityRow = (
  input: InsertWorktreeInstanceInput,
  instanceId: string,
): void => {
  input.database
    .prepare(
      `INSERT INTO execution_worktree_identities(
        checkout_id, workspace_id, repository_id, instance_id, root_path,
        root_path_key, root_device, root_inode, git_directory,
        git_directory_key, git_directory_device, git_directory_inode,
        git_common_directory, git_common_device, git_common_inode, branch,
        base_revision, head_revision, dirty, ownership_kind, lifecycle_state,
        revision, observed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        'ready', 1, ?, ?, ?)`,
    )
    .run(...identityInsertValues(input, instanceId));
};

const insertWorktreeInstance = (input: InsertWorktreeInstanceInput): string => {
  requireSettledIdentity(input.launch, input.identity);
  const instanceId = newId("exec");
  insertInstanceRow(input, instanceId);
  input.database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES ('execution_instance', ?, 1)`,
    )
    .run(instanceId);
  insertIdentityRow(input, instanceId);
  return instanceId;
};

const updateCheckoutAfterSuccess = (input: {
  readonly current: ExecutionWorktreeOperation;
  readonly database: WorktreeOperationDatabase;
  readonly identity: SettledWorktreeIdentity;
  readonly recordedAt: string;
}): void => {
  const result = input.database
    .prepare(
      `UPDATE workspace_checkouts SET branch = ?, head_revision = ?, dirty = ?,
       state = 'ready', revision = revision + 1, updated_at = ?
       WHERE checkout_id = ? AND state = 'provisioning'`,
    )
    .run(
      input.identity.branch,
      input.identity.headRevision,
      input.identity.dirty ? 1 : 0,
      input.recordedAt,
      input.current.checkoutId,
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The worktree checkout changed before settlement.",
      true,
    );
  }
};

const worktreeSettlementColumns = (
  settlement: ExecutionWorktreeSettlement,
) => ({
  cleanup:
    settlement.state === "outcome_unknown" ||
    settlement.state === "cleanup_unknown"
      ? "unknown"
      : "clean",
  failure: settlement.state === "failed" ? settlement.failure : nullValue,
});

type WorktreeOperationSettlementWrite = {
  readonly current: ExecutionWorktreeOperation;
  readonly database: WorktreeOperationDatabase;
  readonly expectedState?: "dispatching" | "outcome_unknown";
  readonly instanceId?: string;
  readonly recordedAt: string;
  readonly settlement: ExecutionWorktreeSettlement;
};

const writeWorktreeOperationSettlement = (
  input: WorktreeOperationSettlementWrite,
) => {
  const columns = worktreeSettlementColumns(input.settlement);
  return input.database
    .prepare(
      `UPDATE execution_worktree_operations SET state = ?, cleanup_state = ?,
       failure_reason = ?, instance_id = COALESCE(?, instance_id),
       revision = revision + 1, updated_at = ?
       WHERE operation_id = ? AND state = ?`,
    )
    .run(
      input.settlement.state,
      columns.cleanup,
      columns.failure,
      input.instanceId ?? nullValue,
      input.recordedAt,
      input.current.id,
      input.expectedState ?? "dispatching",
    );
};

const updateWorktreeOperationSettlement = (
  input: WorktreeOperationSettlementWrite,
): void => {
  if (writeWorktreeOperationSettlement(input).changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree operation changed before settlement.",
    true,
  );
};

type WorktreeSettlementWrite = {
  readonly current: ExecutionWorktreeOperation;
  readonly database: WorktreeOperationDatabase;
  readonly expectedState?: "dispatching" | "outcome_unknown";
  readonly nextWorkspaceRevision: bigint;
  readonly recordedAt: string;
  readonly settlement: ExecutionWorktreeSettlement;
};
type CreateOrImportSettlementWrite = WorktreeSettlementWrite & {
  readonly launch: Omit<ExecutionWorktreeLaunch, "operation">;
};

const succeedCreateOrImport = (
  input: CreateOrImportSettlementWrite & {
    readonly settlement: Extract<
      ExecutionWorktreeSettlement,
      { state: "succeeded" }
    >;
  },
): void => {
  const instanceId = insertWorktreeInstance({
    ...input,
    identity: input.settlement.identity,
  });
  updateCheckoutAfterSuccess({ ...input, identity: input.settlement.identity });
  input.database
    .prepare(
      `UPDATE workspaces SET state = 'ready'
       WHERE workspace_id = ? AND state = 'provisioning'`,
    )
    .run(input.current.workspaceId);
  updateWorktreeOperationSettlement({ ...input, instanceId });
};

const failCreateOrImport = (input: CreateOrImportSettlementWrite): void => {
  input.database
    .prepare(
      `UPDATE workspaces SET state = 'failed'
       WHERE workspace_id = ? AND state = 'provisioning'`,
    )
    .run(input.current.workspaceId);
  input.database
    .prepare(
      `UPDATE workspace_checkouts SET state = 'failed',
       revision = revision + 1, updated_at = ?
       WHERE checkout_id = ? AND state = 'provisioning'`,
    )
    .run(input.recordedAt, input.current.checkoutId);
};

const settleCreateOrImport = (input: CreateOrImportSettlementWrite): void => {
  if (input.settlement.state === "succeeded") {
    succeedCreateOrImport({ ...input, settlement: input.settlement });
    return;
  }
  if (input.settlement.state === "failed") failCreateOrImport(input);
  updateWorktreeOperationSettlement(input);
};

const markRemoved = (input: WorktreeSettlementWrite): void => {
  input.database
    .prepare(
      `UPDATE execution_worktree_identities SET lifecycle_state = 'removed',
       revision = revision + 1, observed_at = ?, updated_at = ?
       WHERE workspace_id = ? AND lifecycle_state = 'removing'`,
    )
    .run(input.recordedAt, input.recordedAt, input.current.workspaceId);
};

const restoreFailedRemoval = (input: WorktreeSettlementWrite): void => {
  input.database
    .prepare(
      "UPDATE workspaces SET state = 'ready' WHERE workspace_id = ? AND state = 'removing'",
    )
    .run(input.current.workspaceId);
  input.database
    .prepare(
      `UPDATE workspace_checkouts SET state = 'ready',
       revision = revision + 1, updated_at = ?
       WHERE checkout_id = ? AND state = 'removing'`,
    )
    .run(input.recordedAt, input.current.checkoutId);
  input.database
    .prepare(
      `UPDATE execution_worktree_identities SET lifecycle_state = 'ready',
       revision = revision + 1, observed_at = ?, updated_at = ?
       WHERE workspace_id = ? AND lifecycle_state = 'removing'`,
    )
    .run(input.recordedAt, input.recordedAt, input.current.workspaceId);
};

const settleRemove = (input: WorktreeSettlementWrite): void => {
  if (input.settlement.state === "succeeded") markRemoved(input);
  else if (input.settlement.state === "failed") restoreFailedRemoval(input);
  updateWorktreeOperationSettlement(input);
};

export type SettleWorktreeInput = {
  readonly operationId: string;
  readonly recordedAt: string;
  readonly settlement: ExecutionWorktreeSettlement;
};

export const settleWorktreeByKind = (input: {
  readonly current: ExecutionWorktreeOperation;
  readonly database: WorktreeOperationDatabase;
  readonly expectedState?: "dispatching" | "outcome_unknown";
  readonly launch: Omit<ExecutionWorktreeLaunch, "operation">;
  readonly nextWorkspaceRevision: bigint;
  readonly request: SettleWorktreeInput;
}): void => {
  const common = {
    current: input.current,
    database: input.database,
    ...(input.expectedState === undefined
      ? {}
      : { expectedState: input.expectedState }),
    nextWorkspaceRevision: input.nextWorkspaceRevision,
    recordedAt: input.request.recordedAt,
    settlement: input.request.settlement,
  };
  if (input.current.kind === "remove") settleRemove(common);
  else settleCreateOrImport({ ...common, launch: input.launch });
};

export const settleExecutionWorktreeOperation = (
  database: WorktreeOperationDatabase,
  input: SettleWorktreeInput,
): ExecutionWorktreeOperation => {
  const current = readExecutionWorktreeOperation(database, input.operationId);
  if (current.state !== "dispatching") return current;
  const launch = readLaunch(database, input.operationId);
  transitionWorktreeOperation({
    current,
    database,
    eventType: `execution.worktree.${current.kind}.${input.settlement.state}`,
    mutate: (nextWorkspaceRevision) => {
      settleWorktreeByKind({
        current,
        database,
        launch,
        nextWorkspaceRevision,
        request: input,
      });
    },
    recordedAt: input.recordedAt,
  });
  return readExecutionWorktreeOperation(database, input.operationId);
};
