import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  EXECUTION_SCHEMA_VERSION,
  LOCAL_HOST_PROVIDER_ID,
  type Workspace,
  WORKSPACE_CHECKOUT_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_VERSION,
  type WorkspaceCheckout,
  workspaceCheckoutSchema,
  workspaceSchema,
} from "@maiaos/protocol";
import {
  EXECUTION_WORKTREE_SCHEMA_VERSION,
  type ExecutionWorktreeCreateParameters,
  executionWorktreeCreateParametersSchema,
  type ExecutionWorktreeCreateResult,
  executionWorktreeCreateResultSchema,
  type ExecutionWorktreeFailure,
  type ExecutionWorktreeImportParameters,
  executionWorktreeImportParametersSchema,
  type ExecutionWorktreeImportResult,
  executionWorktreeImportResultSchema,
  type ExecutionWorktreeInstance,
  executionWorktreeInstanceSchema,
  type ExecutionWorktreeOperation,
  executionWorktreeOperationSchema,
  type ExecutionWorktreeReconcileParameters,
  executionWorktreeReconcileParametersSchema,
  type ExecutionWorktreeReconcileResult,
  executionWorktreeReconcileResultSchema,
  type ExecutionWorktreeRemoveApplyParameters,
  executionWorktreeRemoveApplyParametersSchema,
  type ExecutionWorktreeRemoveApplyResult,
  executionWorktreeRemoveApplyResultSchema,
  type ExecutionWorktreeRemoveBlocker,
  type ExecutionWorktreeRemovePlanResult,
  executionWorktreeRemovePlanResultSchema,
  type ExecutionWorktreeStatusResult,
  executionWorktreeStatusResultSchema,
  LOCAL_WORKTREE_PROFILE_ID,
  LOCAL_WORKTREE_VARIANT,
  MAX_EXECUTION_WORKTREE_PATH_BYTES,
} from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { repositoryPathKey } from "../../project-workspace/repository/index.js";
import {
  insertInitialWorkspaceContext,
  showWorkspace,
} from "../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  appendFollowUpEventWithMutation,
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import type { ImportedWorktreeIdentity } from "./worktree-observation-storage.js";

const ACTOR_ID = "actor_local_user";
const WORKSPACE_AGGREGATE = "workspace";
const nullValue: null = JSON.parse("null");
const MAX_IN_FLIGHT_WORKTREE_OPERATIONS = 128;

const newId = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const operationRowSchema = Schema.Struct({
  checkoutId: Schema.String,
  cleanup: Schema.String,
  commandId: Schema.String,
  failure: Schema.NullOr(Schema.String),
  id: Schema.String,
  instanceId: Schema.NullOr(Schema.String),
  kind: Schema.String,
  repositoryId: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
  workspaceId: Schema.String,
  workspaceRevision: Schema.BigInt,
});
const decodeOperationRow = Schema.decodeUnknownSync(operationRowSchema);
const preparedPayloadSchema = Schema.Struct({ operationId: Schema.String });
const decodePreparedPayload = Schema.decodeUnknownSync(preparedPayloadSchema);

const launchRowSchema = Schema.Struct({
  baseRevision: Schema.String,
  branch: Schema.String,
  expectedGitCommonDevice: Schema.String,
  expectedGitCommonDirectory: Schema.String,
  expectedGitCommonInode: Schema.String,
  kind: Schema.String,
  ownershipKind: Schema.String,
  plannedPath: Schema.String,
  projectId: Schema.String,
  repositoryRootDevice: Schema.String,
  repositoryRootInode: Schema.String,
  repositoryRootPath: Schema.String,
});
const decodeLaunchRow = Schema.decodeUnknownSync(launchRowSchema);

const repositoryAuthorityRowSchema = Schema.Struct({
  gitCommonDevice: Schema.String,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.String,
  projectId: Schema.String,
  projectRevision: Schema.BigInt,
  rootPath: Schema.String,
});
const decodeRepositoryAuthorityRow = Schema.decodeUnknownSync(
  repositoryAuthorityRowSchema,
);

const identityRowSchema = Schema.Struct({
  baseRevision: Schema.String,
  branch: Schema.String,
  checkoutId: Schema.String,
  dirty: Schema.BigInt,
  gitCommonDevice: Schema.String,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.String,
  gitDirectory: Schema.String,
  gitDirectoryDevice: Schema.String,
  gitDirectoryInode: Schema.String,
  headRevision: Schema.String,
  instanceId: Schema.String,
  lifecycleState: Schema.String,
  ownershipKind: Schema.String,
  repositoryId: Schema.String,
  rootDevice: Schema.String,
  rootInode: Schema.String,
  rootPath: Schema.String,
  workspaceId: Schema.String,
});
const decodeIdentityRow = Schema.decodeUnknownSync(identityRowSchema);

const instanceRevisionRowSchema = Schema.Struct({ revision: Schema.BigInt });
const countRowSchema = Schema.Struct({ count: Schema.BigInt });
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);

const operationSelect = `SELECT operation_id AS id, command_id AS commandId,
 operation_kind AS kind, workspace_id AS workspaceId,
 workspace_revision AS workspaceRevision, checkout_id AS checkoutId,
 repository_id AS repositoryId, instance_id AS instanceId, state,
 cleanup_state AS cleanup, failure_reason AS failure, revision
 FROM execution_worktree_operations`;

const operationProjection = (row: typeof operationRowSchema.Type): unknown => {
  const common = {
    checkoutId: row.checkoutId,
    cleanup: row.cleanup,
    commandId: row.commandId,
    id: row.id,
    kind: row.kind,
    repositoryId: row.repositoryId,
    revision: row.revision.toString(),
    schemaVersion: EXECUTION_WORKTREE_SCHEMA_VERSION,
    state: row.state,
    workspaceId: row.workspaceId,
    workspaceRevision: row.workspaceRevision.toString(),
  };
  if (row.state === "succeeded") {
    return {
      ...common,
      ...(row.instanceId === nullValue ? {} : { instanceId: row.instanceId }),
    };
  }
  return row.state === "failed" ? { ...common, failure: row.failure } : common;
};

const toOperation = (row: unknown): ExecutionWorktreeOperation =>
  executionWorktreeOperationSchema.parse(
    operationProjection(decodeOperationRow(row)),
  );

export const readExecutionWorktreeOperation = (
  database: DatabaseSync,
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
  database: DatabaseSync,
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
  database: DatabaseSync,
  workspaceId: string,
): ExecutionWorktreeInstance | undefined => {
  const statement = statementWithBigInts(
    database,
    `SELECT instance_id AS id, revision FROM execution_instances
     WHERE workspace_id = ? AND profile_id = ?`,
  );
  const row = statement.get(workspaceId, LOCAL_WORKTREE_PROFILE_ID);
  if (row === undefined) return undefined;
  const decoded = Schema.decodeUnknownSync(
    Schema.Struct({ id: Schema.String, revision: Schema.BigInt }),
  )(row);
  return executionWorktreeInstanceSchema.parse({
    id: decoded.id,
    profileId: LOCAL_WORKTREE_PROFILE_ID,
    providerId: LOCAL_HOST_PROVIDER_ID,
    revision: decoded.revision.toString(),
    schemaVersion: EXECUTION_SCHEMA_VERSION,
    state: "folder-bound",
    trust: "trusted_worktree",
    workspaceId,
  });
};

const primaryCheckout = (database: DatabaseSync, workspaceId: string) => {
  const result = showWorkspace(database, workspaceId);
  const checkout = result.checkouts.find((item) => item.role === "primary");
  if (checkout?.mode === "git-worktree") return checkout;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The worktree Workspace has no primary Git worktree checkout.",
  );
};

export const showExecutionWorktreeStatus = (
  database: DatabaseSync,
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

const operationIdFromCommand = (result: PersistedCommandResult): string => {
  try {
    return decodePreparedPayload(JSON.parse(result.resultJson)).operationId;
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted worktree operation receipt is invalid.",
    );
  }
};

const worktreeMutationResult = (
  database: DatabaseSync,
  commandId: string,
  result: PersistedCommandResult,
): ExecutionWorktreeCreateResult | ExecutionWorktreeImportResult => {
  const operation = readExecutionWorktreeOperation(
    database,
    operationIdFromCommand(result),
  );
  const workspace = showWorkspace(database, operation.workspaceId).workspace;
  const value = {
    checkout: primaryCheckout(database, operation.workspaceId),
    delivery: result.duplicate ? ("duplicate" as const) : ("new" as const),
    method:
      operation.kind === "create"
        ? ("execution.worktree.create" as const)
        : ("execution.worktree.import" as const),
    operation,
    receipt: commandReceiptFromPersisted(commandId, result),
    workspace,
  };
  return operation.kind === "create"
    ? executionWorktreeCreateResultSchema.parse(value)
    : executionWorktreeImportResultSchema.parse(value);
};

const readRepositoryAuthority = (
  database: DatabaseSync,
  repositoryId: string,
) => {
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

const requireRepositoryAuthority = (
  database: DatabaseSync,
  input: {
    readonly expectedProjectRevision: string;
    readonly projectId: string;
    readonly repositoryId: string;
  },
) => {
  const authority = readRepositoryAuthority(database, input.repositoryId);
  if (
    authority.projectId === input.projectId &&
    authority.projectRevision.toString() === input.expectedProjectRevision
  )
    return authority;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree Project or repository changed before preparation.",
    true,
  );
};

const requireBoundedPath = (path: string): string => {
  if (
    Buffer.byteLength(path, "utf8") <= MAX_EXECUTION_WORKTREE_PATH_BYTES &&
    path.length > 0
  ) {
    return path;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The node-selected worktree path exceeds its resource limit.",
  );
};

const makeCreatePath = (rootPath: string, workspaceId: string): string =>
  requireBoundedPath(
    join(
      dirname(rootPath),
      ".maia-worktrees",
      `${basename(rootPath)}-${workspaceId.slice(-12)}`,
    ),
  );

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
  database: DatabaseSync,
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
  readonly database: DatabaseSync;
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
  database: DatabaseSync,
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

type PreparedWorktreeWrite = {
  readonly baseRevision: string;
  readonly branch: string;
  readonly checkoutId: string;
  readonly commandId: string;
  readonly database: DatabaseSync;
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

const insertPreparedWorktree = (input: PreparedWorktreeWrite): void => {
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

const replayWorktreeMutation = (input: {
  readonly actorId?: string;
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly method: "execution.worktree.create" | "execution.worktree.import";
  readonly requestDigest: string;
}):
  ExecutionWorktreeCreateResult | ExecutionWorktreeImportResult | undefined => {
  const existing = findPersistedCommand(input.database, {
    actorId: input.actorId ?? ACTOR_ID,
    commandId: input.commandId,
    method: input.method,
    requestDigest: input.requestDigest,
  });
  return existing === undefined
    ? undefined
    : worktreeMutationResult(input.database, input.commandId, existing);
};

const requireImportedIdentity = (
  authority: ReturnType<typeof requireRepositoryAuthority>,
  identity: ImportedWorktreeIdentity,
): void => {
  if (
    identity.branch.length === 0 ||
    identity.gitCommonDirectory !== authority.gitCommonDirectory ||
    identity.gitCommonDirectoryIdentity.device.toString() !==
      authority.gitCommonDevice ||
    identity.gitCommonDirectoryIdentity.inode.toString() !==
      authority.gitCommonInode
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The imported worktree does not match the registered repository identity.",
    );
  }
};

type PrepareMutationInput = {
  readonly actorId?: string;
  readonly authority: ReturnType<typeof requireRepositoryAuthority>;
  readonly baseRevision: string;
  readonly branch: string;
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly dirty: boolean;
  readonly headRevision: string;
  readonly kind: "create" | "import";
  readonly method: "execution.worktree.create" | "execution.worktree.import";
  readonly ownershipKind: "imported" | "maia-created";
  readonly path: string;
  readonly projectId: string;
  readonly recordedAt: string;
  readonly repositoryId: string;
  readonly requestDigest: string;
  readonly workspaceId?: string;
};

type PreparedIds = {
  readonly checkoutId: string;
  readonly locationId: string;
  readonly operationId: string;
  readonly workspaceId: string;
};

const worktreeMutationCommand = (
  input: PrepareMutationInput,
  ids: PreparedIds,
) => ({
  actorId: input.actorId ?? ACTOR_ID,
  aggregateId: ids.workspaceId,
  aggregateType: WORKSPACE_AGGREGATE,
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify({
    operationId: ids.operationId,
    repositoryId: input.repositoryId,
    workspaceId: ids.workspaceId,
  }),
  eventType: `execution.worktree.${input.kind}.prepared`,
  expectedRevision: 0n,
  method: input.method,
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ operationId: ids.operationId }),
  targetId: ids.workspaceId,
  targetType: WORKSPACE_AGGREGATE,
});

const preparedWorktreeWrite = (
  input: PrepareMutationInput,
  ids: PreparedIds,
  receipt: { readonly aggregateRevision: string; readonly receiptId: string },
): PreparedWorktreeWrite => ({
  ...input,
  ...ids,
  expectedGitCommonDevice: input.authority.gitCommonDevice,
  expectedGitCommonDirectory: input.authority.gitCommonDirectory,
  expectedGitCommonInode: input.authority.gitCommonInode,
  receiptId: receipt.receiptId,
  workspaceRevision: receipt.aggregateRevision,
});

const prepareWorktreeMutation = (
  input: PrepareMutationInput,
): ExecutionWorktreeCreateResult | ExecutionWorktreeImportResult => {
  const ids = {
    checkoutId: newId("checkout"),
    locationId: newId("location"),
    operationId: newId("operation"),
    workspaceId: input.workspaceId ?? newId("workspace"),
  };
  const result = commitCommandWithReceiptMutation({
    database: input.database,
    input: worktreeMutationCommand(input, ids),
    mutateAfterReceipt: (receipt) => {
      insertPreparedWorktree(preparedWorktreeWrite(input, ids, receipt));
    },
    receiptId: newId("receipt"),
    recordedAt: input.recordedAt,
  });
  return worktreeMutationResult(input.database, input.commandId, result);
};

type PrepareCreateInput = {
  /** Who the receipt names; the operator when absent. */
  readonly actorId?: string;
  readonly parameters: ExecutionWorktreeCreateParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const createMutationInput = (
  database: DatabaseSync,
  input: PrepareCreateInput,
  parameters: ExecutionWorktreeCreateParameters,
): PrepareMutationInput => {
  const authority = requireRepositoryAuthority(database, parameters);
  const workspaceId = newId("workspace");
  return {
    actorId: input.actorId,
    authority,
    baseRevision: parameters.baseRevision,
    branch: `maia/${workspaceId}`,
    commandId: parameters.commandId,
    database,
    dirty: false,
    headRevision: parameters.baseRevision,
    kind: "create",
    method: "execution.worktree.create",
    ownershipKind: "maia-created",
    path: makeCreatePath(authority.rootPath, workspaceId),
    projectId: parameters.projectId,
    recordedAt: input.recordedAt,
    repositoryId: parameters.repositoryId,
    requestDigest: input.requestDigest,
    workspaceId,
  };
};

export const prepareExecutionWorktreeCreate = (
  database: DatabaseSync,
  rawInput: PrepareCreateInput,
): ExecutionWorktreeCreateResult => {
  const parameters = executionWorktreeCreateParametersSchema.parse(
    rawInput.parameters,
  );
  const replay = replayWorktreeMutation({
    actorId: rawInput.actorId,
    commandId: parameters.commandId,
    database,
    method: "execution.worktree.create",
    requestDigest: rawInput.requestDigest,
  });
  return executionWorktreeCreateResultSchema.parse(
    replay ??
      prepareWorktreeMutation(
        createMutationInput(database, rawInput, parameters),
      ),
  );
};

type PrepareImportInput = {
  readonly identity: ImportedWorktreeIdentity;
  readonly parameters: ExecutionWorktreeImportParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const importMutationInput = (
  database: DatabaseSync,
  input: PrepareImportInput,
  parameters: ExecutionWorktreeImportParameters,
): PrepareMutationInput => {
  const authority = requireRepositoryAuthority(database, parameters);
  requireImportedIdentity(authority, input.identity);
  if (input.identity.rootPath !== parameters.rootPath)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The imported worktree path changed before preparation.",
    );
  return {
    authority,
    baseRevision: input.identity.headRevision,
    branch: input.identity.branch,
    commandId: parameters.commandId,
    database,
    dirty: input.identity.dirty,
    headRevision: input.identity.headRevision,
    kind: "import",
    method: "execution.worktree.import",
    ownershipKind: "imported",
    path: input.identity.rootPath,
    projectId: parameters.projectId,
    recordedAt: input.recordedAt,
    repositoryId: parameters.repositoryId,
    requestDigest: input.requestDigest,
  };
};

export const prepareExecutionWorktreeImport = (
  database: DatabaseSync,
  rawInput: PrepareImportInput,
): ExecutionWorktreeImportResult => {
  const parameters = executionWorktreeImportParametersSchema.parse(
    rawInput.parameters,
  );
  const replay = replayWorktreeMutation({
    commandId: parameters.commandId,
    database,
    method: "execution.worktree.import",
    requestDigest: rawInput.requestDigest,
  });
  return executionWorktreeImportResultSchema.parse(
    replay ??
      prepareWorktreeMutation(
        importMutationInput(database, rawInput, parameters),
      ),
  );
};

export type ExecutionWorktreeLaunch = {
  readonly baseRevision: string;
  readonly branch: string;
  readonly expectedGitCommonDirectory: string;
  readonly expectedGitCommonDirectoryIdentity: {
    readonly device: bigint;
    readonly inode: bigint;
  };
  readonly kind: "create" | "import" | "remove";
  readonly operation: ExecutionWorktreeOperation;
  readonly ownershipKind: "imported" | "maia-created";
  readonly plannedPath: string;
  readonly projectId: string;
  readonly repositoryIdentity: {
    readonly gitCommonDirectory: string;
    readonly gitCommonDirectoryIdentity: {
      readonly device: bigint;
      readonly inode: bigint;
    };
    readonly rootIdentity: { readonly device: bigint; readonly inode: bigint };
    readonly rootPath: string;
  };
};

const readLaunchRow = (database: DatabaseSync, operationId: string) => {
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

const launchDirectoryIdentity = (device: string, inode: string) => ({
  device: BigInt(device),
  inode: BigInt(inode),
});

const requireLaunchKinds = (
  launch: ReturnType<typeof decodeLaunchRow>,
): void => {
  if (
    ["create", "import", "remove"].includes(launch.kind) &&
    ["imported", "maia-created"].includes(launch.ownershipKind)
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The worktree launch record is invalid.",
  );
};

const decodeLaunch = (
  launch: ReturnType<typeof decodeLaunchRow>,
): Omit<ExecutionWorktreeLaunch, "operation"> => {
  requireLaunchKinds(launch);
  const commonIdentity = launchDirectoryIdentity(
    launch.expectedGitCommonDevice,
    launch.expectedGitCommonInode,
  );
  return {
    baseRevision: launch.baseRevision,
    branch: launch.branch,
    expectedGitCommonDirectory: launch.expectedGitCommonDirectory,
    expectedGitCommonDirectoryIdentity: commonIdentity,
    kind: launch.kind as ExecutionWorktreeLaunch["kind"],
    ownershipKind:
      launch.ownershipKind as ExecutionWorktreeLaunch["ownershipKind"],
    plannedPath: launch.plannedPath,
    projectId: launch.projectId,
    repositoryIdentity: {
      gitCommonDirectory: launch.expectedGitCommonDirectory,
      gitCommonDirectoryIdentity: commonIdentity,
      rootIdentity: launchDirectoryIdentity(
        launch.repositoryRootDevice,
        launch.repositoryRootInode,
      ),
      rootPath: launch.repositoryRootPath,
    },
  };
};

const readLaunch = (
  database: DatabaseSync,
  operationId: string,
): Omit<ExecutionWorktreeLaunch, "operation"> =>
  decodeLaunch(readLaunchRow(database, operationId));

const readWorkspaceAggregateRevision = (
  database: DatabaseSync,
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

const updateWorkspaceRevision = (input: {
  readonly database: DatabaseSync;
  readonly nextRevision: bigint;
  readonly previousRevision: bigint;
  readonly recordedAt: string;
  readonly workspaceId: string;
}): void => {
  const result = input.database
    .prepare(
      `UPDATE workspaces SET revision = ?, updated_at = ?
       WHERE workspace_id = ? AND revision = ?`,
    )
    .run(
      input.nextRevision,
      input.recordedAt,
      input.workspaceId,
      input.previousRevision,
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The worktree Workspace changed before its lifecycle transition.",
      true,
    );
  }
};

type WorktreeTransition = {
  readonly current: ExecutionWorktreeOperation;
  readonly database: DatabaseSync;
  readonly eventType: string;
  readonly mutate: (nextWorkspaceRevision: bigint) => void;
  readonly recordedAt: string;
};

const worktreeTransitionMutation = (
  input: WorktreeTransition,
  previousRevision: bigint,
  nextRevision: bigint,
): void => {
  input.mutate(nextRevision);
  updateWorkspaceRevision({
    database: input.database,
    nextRevision,
    previousRevision,
    recordedAt: input.recordedAt,
    workspaceId: input.current.workspaceId,
  });
};

const transitionWorktreeOperation = (input: WorktreeTransition): void => {
  const previousRevision = readWorkspaceAggregateRevision(
    input.database,
    input.current.workspaceId,
  );
  const nextRevision = advanceSignedSqliteInteger(previousRevision);
  appendFollowUpEventWithMutation({
    database: input.database,
    event: {
      aggregateId: input.current.workspaceId,
      aggregateType: WORKSPACE_AGGREGATE,
      commandId: input.current.commandId,
      eventPayloadJson: JSON.stringify({ operationId: input.current.id }),
      eventType: input.eventType,
      expectedRevision: previousRevision,
    },
    mutate: () => {
      worktreeTransitionMutation(input, previousRevision, nextRevision);
    },
    recordedAt: input.recordedAt,
  });
};

const markOperationDispatching = (
  database: DatabaseSync,
  operationId: string,
  recordedAt: string,
): void => {
  const result = database
    .prepare(
      `UPDATE execution_worktree_operations
       SET state = 'dispatching', revision = revision + 1, updated_at = ?
       WHERE operation_id = ? AND state = 'prepared'`,
    )
    .run(recordedAt, operationId);
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The worktree operation was already claimed.",
      true,
    );
  }
};

export type ExecutionWorktreeClaim =
  | { readonly kind: "claimed"; readonly launch: ExecutionWorktreeLaunch }
  | {
      readonly kind: "not-dispatchable";
      readonly operation: ExecutionWorktreeOperation;
    };

export const readExecutionWorktreeLaunch = (
  database: DatabaseSync,
  operationId: string,
): ExecutionWorktreeLaunch => ({
  ...readLaunch(database, operationId),
  operation: readExecutionWorktreeOperation(database, operationId),
});

const claimedWorktree = (
  database: DatabaseSync,
  operationId: string,
): ExecutionWorktreeClaim => ({
  kind: "claimed",
  launch: readExecutionWorktreeLaunch(database, operationId),
});

export const claimPreparedExecutionWorktreeOperation = (
  database: DatabaseSync,
  operationId: string,
  recordedAt: string,
): ExecutionWorktreeClaim => {
  const current = readExecutionWorktreeOperation(database, operationId);
  if (current.state !== "prepared") {
    return { kind: "not-dispatchable", operation: current };
  }
  const mutate = (): void => {
    markOperationDispatching(database, operationId, recordedAt);
  };
  transitionWorktreeOperation({
    current,
    database,
    eventType: `execution.worktree.${current.kind}.dispatching`,
    mutate,
    recordedAt,
  });
  return claimedWorktree(database, operationId);
};

export type SettledWorktreeIdentity = ImportedWorktreeIdentity;
export type ExecutionWorktreeSettlement =
  | { readonly failure: ExecutionWorktreeFailure; readonly state: "failed" }
  | { readonly identity: SettledWorktreeIdentity; readonly state: "succeeded" }
  | { readonly state: "cleanup_unknown" }
  | { readonly state: "outcome_unknown" };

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
  readonly database: DatabaseSync;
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
  readonly database: DatabaseSync;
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
  readonly database: DatabaseSync;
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
  readonly database: DatabaseSync;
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

type SettleWorktreeInput = {
  readonly operationId: string;
  readonly recordedAt: string;
  readonly settlement: ExecutionWorktreeSettlement;
};

const settleWorktreeByKind = (input: {
  readonly current: ExecutionWorktreeOperation;
  readonly database: DatabaseSync;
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
  database: DatabaseSync,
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

const readIdentity = (database: DatabaseSync, workspaceId: string) => {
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

const count = (database: DatabaseSync, sql: string, value: string): bigint =>
  decodeCountRow(statementWithBigInts(database, sql).get(value)).count;

const hasActiveSession = (
  database: DatabaseSync,
  workspaceId: string,
): boolean =>
  count(
    database,
    `SELECT count(*) AS count FROM sessions
     WHERE workspace_id = ? AND state NOT IN ('stopped', 'failed')`,
    workspaceId,
  ) > 0n;

const hasPlacement = (database: DatabaseSync, workspaceId: string): boolean =>
  count(
    database,
    "SELECT count(*) AS count FROM execution_placements WHERE workspace_id = ?",
    workspaceId,
  ) > 0n;

const hasActiveInstanceOperation = (
  database: DatabaseSync,
  instanceId: string,
): boolean =>
  count(
    database,
    "SELECT count(*) AS count FROM execution_active_operations WHERE instance_id = ?",
    instanceId,
  ) > 0n;

const identityBlockers = (
  identity: ReturnType<typeof readIdentity>,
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
  database: DatabaseSync,
  identity: ReturnType<typeof readIdentity>,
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

const requireWorktreeInstance = (
  database: DatabaseSync,
  workspaceId: string,
): ExecutionWorktreeInstance => {
  const instance = readWorktreeInstance(database, workspaceId);
  if (instance !== undefined) return instance;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The worktree removal instance is missing.",
  );
};

const removalPlanValue = (
  database: DatabaseSync,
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
  database: DatabaseSync,
  workspaceId: string,
): ExecutionWorktreeRemovePlanResult =>
  executionWorktreeRemovePlanResultSchema.parse({
    method: "execution.worktree.remove.plan",
    plan: removalPlanValue(database, workspaceId),
  });

const removeResultFromCommand = (
  database: DatabaseSync,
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
};

const requireCurrentRemovePlan = (
  database: DatabaseSync,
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
  readonly database: DatabaseSync;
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
  readonly database: DatabaseSync;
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
  readonly identity: ReturnType<typeof readIdentity>;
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
  readonly database: DatabaseSync;
  readonly identity: ReturnType<typeof readIdentity>;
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
  readonly database: DatabaseSync;
  readonly identity: ReturnType<typeof readIdentity>;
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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
  database: DatabaseSync,
  rawInput: PrepareRemoveInput,
): ExecutionWorktreeRemoveApplyResult => {
  const parameters = executionWorktreeRemoveApplyParametersSchema.parse(
    rawInput.parameters,
  );
  const replay = replayRemoval(database, parameters, rawInput.requestDigest);
  if (replay !== undefined) return replay;
  requireCurrentRemovePlan(database, parameters);
  const result = commitPreparedRemoval(database, rawInput, parameters);
  return removeResultFromCommand(database, parameters.commandId, result);
};

type ReconcileWorktreeInput = {
  readonly actorId?: string;
  readonly parameters: ExecutionWorktreeReconcileParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
  readonly settlement?: Extract<
    ExecutionWorktreeSettlement,
    { readonly state: "failed" | "succeeded" }
  >;
};

const reconcileResultFromCommand = (
  database: DatabaseSync,
  commandId: string,
  result: PersistedCommandResult,
): ExecutionWorktreeReconcileResult =>
  executionWorktreeReconcileResultSchema.parse({
    delivery: result.duplicate ? "duplicate" : "new",
    method: "execution.worktree.reconcile",
    operation: readExecutionWorktreeOperation(
      database,
      operationIdFromCommand(result),
    ),
    receipt: commandReceiptFromPersisted(commandId, result),
  });

const replayReconciliation = (
  database: DatabaseSync,
  parameters: ExecutionWorktreeReconcileParameters,
  rawInput: ReconcileWorktreeInput,
): ExecutionWorktreeReconcileResult | undefined => {
  const existing = findPersistedCommand(database, {
    actorId: rawInput.actorId ?? ACTOR_ID,
    commandId: parameters.commandId,
    method: "execution.worktree.reconcile",
    requestDigest: rawInput.requestDigest,
  });
  return existing === undefined
    ? undefined
    : reconcileResultFromCommand(database, parameters.commandId, existing);
};

const requireReconcileTarget = (
  database: DatabaseSync,
  parameters: ExecutionWorktreeReconcileParameters,
): ExecutionWorktreeOperation => {
  const current = readExecutionWorktreeOperation(
    database,
    parameters.operationId,
  );
  if (
    current.revision !== parameters.expectedOperationRevision ||
    !["cleanup_unknown", "outcome_unknown"].includes(current.state)
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The worktree operation changed before reconciliation.",
      true,
    );
  }
  return current;
};

const reconciliationCommand = (input: {
  readonly actorId: string;
  readonly current: ExecutionWorktreeOperation;
  readonly parameters: ExecutionWorktreeReconcileParameters;
  readonly requestDigest: string;
  readonly workspaceRevision: bigint;
}) => ({
  actorId: input.actorId,
  aggregateId: input.current.workspaceId,
  aggregateType: WORKSPACE_AGGREGATE,
  commandId: input.parameters.commandId,
  eventPayloadJson: JSON.stringify({ operationId: input.current.id }),
  eventType: "execution.worktree.reconciled",
  expectedRevision: input.workspaceRevision,
  method: "execution.worktree.reconcile",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ operationId: input.current.id }),
  targetId: input.current.workspaceId,
  targetType: WORKSPACE_AGGREGATE,
});

type ApplyReconciliationInput = {
  readonly current: ExecutionWorktreeOperation;
  readonly database: DatabaseSync;
  readonly nextWorkspaceRevision: bigint;
  readonly recordedAt: string;
  readonly settlement?: ReconcileWorktreeInput["settlement"];
};

const settleReconciliation = (
  input: ApplyReconciliationInput & {
    readonly settlement: NonNullable<ApplyReconciliationInput["settlement"]>;
  },
): void => {
  settleWorktreeByKind({
    current: input.current,
    database: input.database,
    expectedState: "outcome_unknown",
    launch: readLaunch(input.database, input.current.id),
    nextWorkspaceRevision: input.nextWorkspaceRevision,
    request: {
      operationId: input.current.id,
      recordedAt: input.recordedAt,
      settlement: input.settlement,
    },
  });
};

const advanceUnresolvedReconciliation = (
  input: ApplyReconciliationInput,
): void => {
  const operation = input.database
    .prepare(
      `UPDATE execution_worktree_operations
       SET revision = revision + 1, updated_at = ?
       WHERE operation_id = ? AND revision = ? AND state = ?`,
    )
    .run(
      input.recordedAt,
      input.current.id,
      BigInt(input.current.revision),
      input.current.state,
    );
  if (operation.changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree operation changed during reconciliation.",
    true,
  );
};

const applyReconciliation = (input: ApplyReconciliationInput): void => {
  if (
    input.settlement !== undefined &&
    input.current.state === "outcome_unknown"
  ) {
    settleReconciliation({ ...input, settlement: input.settlement });
  } else {
    advanceUnresolvedReconciliation(input);
  }
  updateWorkspaceRevision({
    database: input.database,
    nextRevision: input.nextWorkspaceRevision,
    previousRevision: input.nextWorkspaceRevision - 1n,
    recordedAt: input.recordedAt,
    workspaceId: input.current.workspaceId,
  });
};

type CommitReconciliationInput = {
  readonly current: ExecutionWorktreeOperation;
  readonly database: DatabaseSync;
  readonly parameters: ExecutionWorktreeReconcileParameters;
  readonly rawInput: ReconcileWorktreeInput;
};

const applyReconciliationReceipt = (
  input: CommitReconciliationInput,
  aggregateRevision: string,
): void => {
  applyReconciliation({
    current: input.current,
    database: input.database,
    nextWorkspaceRevision: BigInt(aggregateRevision),
    recordedAt: input.rawInput.recordedAt,
    ...(input.rawInput.settlement === undefined
      ? {}
      : { settlement: input.rawInput.settlement }),
  });
};

const commitReconciliation = (
  input: CommitReconciliationInput,
): PersistedCommandResult =>
  commitCommandWithReceiptMutation({
    database: input.database,
    input: reconciliationCommand({
      actorId: input.rawInput.actorId ?? ACTOR_ID,
      current: input.current,
      parameters: input.parameters,
      requestDigest: input.rawInput.requestDigest,
      workspaceRevision: readWorkspaceAggregateRevision(
        input.database,
        input.current.workspaceId,
      ),
    }),
    mutateAfterReceipt: (receipt) => {
      applyReconciliationReceipt(input, receipt.aggregateRevision);
    },
    receiptId: newId("receipt"),
    recordedAt: input.rawInput.recordedAt,
  });

export const reconcileExecutionWorktreeOperation = (
  database: DatabaseSync,
  rawInput: ReconcileWorktreeInput,
): ExecutionWorktreeReconcileResult => {
  const parameters = executionWorktreeReconcileParametersSchema.parse(
    rawInput.parameters,
  );
  const replay = replayReconciliation(database, parameters, rawInput);
  if (replay !== undefined) return replay;
  const current = requireReconcileTarget(database, parameters);
  const result = commitReconciliation({
    current,
    database,
    parameters,
    rawInput,
  });
  return reconcileResultFromCommand(database, parameters.commandId, result);
};

export const reconcileDispatchingExecutionWorktrees = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const rows = database
    .prepare(
      `SELECT operation_id AS operationId
       FROM execution_worktree_operations WHERE state = 'dispatching'
       ORDER BY sequence LIMIT ?`,
    )
    .all(MAX_IN_FLIGHT_WORKTREE_OPERATIONS + 1);
  if (rows.length > MAX_IN_FLIGHT_WORKTREE_OPERATIONS) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The in-flight worktree operation count exceeds its bound.",
    );
  }
  rows.forEach((row) => {
    const operationId = Schema.decodeUnknownSync(
      Schema.Struct({ operationId: Schema.String }),
    )(row).operationId;
    settleExecutionWorktreeOperation(database, {
      operationId,
      recordedAt,
      settlement: { state: "outcome_unknown" },
    });
  });
  return rows.length;
};
