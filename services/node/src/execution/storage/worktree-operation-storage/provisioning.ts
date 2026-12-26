import {
  type Workspace,
  WORKSPACE_CHECKOUT_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_VERSION,
  type WorkspaceCheckout,
  workspaceCheckoutSchema,
  workspaceSchema,
} from "@maiaos/protocol";
import { LOCAL_WORKTREE_PROFILE_ID } from "@maiaos/protocol/execution-candidate";

import { repositoryPathKey } from "../../../project-workspace/repository/index.js";
import { insertInitialWorkspaceContext } from "../../../project-workspace/storage/index.js";

import { nullValue, type WorktreeOperationDatabase } from "./records.js";

const makeWorktreeWorkspace = (input: {
  readonly projectId: string;
  readonly recordedAt: string;
  readonly workspaceId: string;
}): Workspace =>
  workspaceSchema.parse({
    createdAt: input.recordedAt,
    id: input.workspaceId,
    kind: "git-worktree",
    name: `worktree-${input.workspaceId.slice(-8)}`,
    projectId: input.projectId,
    revision: "1",
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    state: "provisioning",
    updatedAt: input.recordedAt,
  });

type WorktreeCheckoutInput = {
  readonly baseRevision: string;
  readonly branch: string;
  readonly checkoutId: string;
  readonly creationReceiptId: string;
  readonly dirty: boolean;
  readonly headRevision: string;
  readonly locationId: string;
  readonly ownershipKind: "imported" | "maia-created";
  readonly recordedAt: string;
  readonly repositoryId: string;
  readonly workspaceId: string;
};

const checkoutOwnership = (input: WorktreeCheckoutInput) =>
  input.ownershipKind === "maia-created"
    ? ({
        cleanup: "plan-required",
        creationReceiptId: input.creationReceiptId,
        kind: "maia-created",
      } as const)
    : ({ cleanup: "unregister-only", kind: "imported" } as const);

const makeWorktreeCheckout = (
  input: WorktreeCheckoutInput,
): WorkspaceCheckout =>
  workspaceCheckoutSchema.parse({
    baseRevision: input.baseRevision,
    branch: input.branch,
    createdAt: input.recordedAt,
    dirty: input.dirty,
    headRevision: input.headRevision,
    id: input.checkoutId,
    locationId: input.locationId,
    mode: "git-worktree",
    ownership: checkoutOwnership(input),
    repositoryId: input.repositoryId,
    revision: "1",
    role: "primary",
    schemaVersion: WORKSPACE_CHECKOUT_SCHEMA_VERSION,
    state: "provisioning",
    updatedAt: input.recordedAt,
    workspaceId: input.workspaceId,
  });

const insertWorkspace = (
  database: WorktreeOperationDatabase,
  workspace: Workspace,
): void => {
  database
    .prepare(
      `INSERT INTO workspaces(
        workspace_id, project_id, name, kind, state, revision,
        created_at, updated_at
      ) VALUES (?, ?, ?, 'git-worktree', 'provisioning', 1, ?, ?)`,
    )
    .run(
      workspace.id,
      workspace.projectId,
      workspace.name,
      workspace.createdAt,
      workspace.updatedAt,
    );
};

const checkoutInsertValues = (input: {
  readonly checkout: WorkspaceCheckout;
  readonly path: string;
}) => {
  const ownership = input.checkout.ownership;
  return [
    input.checkout.id,
    input.checkout.workspaceId,
    input.checkout.repositoryId,
    input.checkout.locationId,
    input.path,
    repositoryPathKey(input.path),
    input.checkout.branch,
    input.checkout.baseRevision,
    input.checkout.headRevision,
    input.checkout.dirty ? 1 : 0,
    ownership.kind,
    ownership.cleanup,
    ownership.kind === "maia-created" ? ownership.creationReceiptId : nullValue,
    input.checkout.createdAt,
    input.checkout.updatedAt,
  ] as const;
};

const insertCheckout = (input: {
  readonly checkout: WorkspaceCheckout;
  readonly database: WorktreeOperationDatabase;
  readonly path: string;
}): void => {
  input.database
    .prepare(
      `INSERT INTO workspace_checkouts(
        checkout_id, workspace_id, repository_id, role, location_id, path,
        path_key, checkout_mode, branch, base_revision, head_revision, dirty,
        ownership_kind, cleanup_policy, creation_receipt_id, state, revision,
        created_at, updated_at
      ) VALUES (?, ?, ?, 'primary', ?, ?, ?, 'git-worktree', ?, ?, ?, ?,
        ?, ?, ?, 'provisioning', 1, ?, ?)`,
    )
    .run(...checkoutInsertValues(input));
};

const insertWorktreeBinding = (
  database: WorktreeOperationDatabase,
  workspaceId: string,
  recordedAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO workspace_execution_bindings(
        workspace_id, profile_id, policy_id, created_at, updated_at
      ) VALUES (?, ?, NULL, ?, ?)`,
    )
    .run(workspaceId, LOCAL_WORKTREE_PROFILE_ID, recordedAt, recordedAt);
};

export type PreparedWorktreeWrite = {
  readonly baseRevision: string;
  readonly branch: string;
  readonly checkoutId: string;
  readonly commandId: string;
  readonly database: WorktreeOperationDatabase;
  readonly dirty: boolean;
  readonly expectedGitCommonDevice: string;
  readonly expectedGitCommonDirectory: string;
  readonly expectedGitCommonInode: string;
  readonly headRevision: string;
  readonly kind: "create" | "import";
  readonly locationId: string;
  readonly operationId: string;
  readonly ownershipKind: "imported" | "maia-created";
  readonly path: string;
  readonly projectId: string;
  readonly receiptId: string;
  readonly recordedAt: string;
  readonly repositoryId: string;
  readonly workspaceId: string;
  readonly workspaceRevision: string;
};

const preparedOperationValues = (input: PreparedWorktreeWrite) =>
  [
    input.operationId,
    input.commandId,
    input.kind,
    input.workspaceId,
    BigInt(input.workspaceRevision),
    input.checkoutId,
    input.repositoryId,
    input.projectId,
    input.path,
    repositoryPathKey(input.path),
    input.branch,
    input.baseRevision,
    input.ownershipKind,
    input.expectedGitCommonDirectory,
    input.expectedGitCommonDevice,
    input.expectedGitCommonInode,
    input.recordedAt,
    input.recordedAt,
  ] as const;

const insertPreparedOperation = (input: PreparedWorktreeWrite): void => {
  input.database
    .prepare(
      `INSERT INTO execution_worktree_operations(
        operation_id, command_id, operation_kind, workspace_id,
        workspace_revision, checkout_id, repository_id, instance_id,
        project_id, planned_path, planned_path_key, branch, base_revision,
        ownership_kind, expected_git_common_directory,
        expected_git_common_device, expected_git_common_inode, state,
        cleanup_state, failure_reason, revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        'prepared', 'pending', NULL, 1, ?, ?)`,
    )
    .run(...preparedOperationValues(input));
};

export const insertPreparedWorktree = (input: PreparedWorktreeWrite): void => {
  const workspace = makeWorktreeWorkspace(input);
  const checkout = makeWorktreeCheckout({
    ...input,
    creationReceiptId: input.receiptId,
  });
  insertWorkspace(input.database, workspace);
  insertCheckout({ checkout, database: input.database, path: input.path });
  insertInitialWorkspaceContext(input.database, {
    projectId: input.projectId,
    recordedAt: input.recordedAt,
    repositoryId: input.repositoryId,
    workspaceId: input.workspaceId,
  });
  insertWorktreeBinding(input.database, input.workspaceId, input.recordedAt);
  insertPreparedOperation(input);
};
