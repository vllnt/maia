import { basename, dirname, join } from "node:path";

import {
  type ExecutionWorktreeCreateParameters,
  executionWorktreeCreateParametersSchema,
  type ExecutionWorktreeCreateResult,
  executionWorktreeCreateResultSchema,
  type ExecutionWorktreeImportParameters,
  executionWorktreeImportParametersSchema,
  type ExecutionWorktreeImportResult,
  executionWorktreeImportResultSchema,
  MAX_EXECUTION_WORKTREE_PATH_BYTES,
} from "@maiaos/protocol/execution-candidate";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { showWorkspace } from "../../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { requireBranchUnused } from "../placement-database-operations/index.js";

import {
  insertPreparedWorktree,
  type PreparedWorktreeWrite,
} from "./provisioning.js";
import {
  primaryCheckout,
  readExecutionWorktreeOperation,
  requireRepositoryAuthority,
} from "./queries.js";
import {
  ACTOR_ID,
  newId,
  operationIdFromCommand,
  type RepositoryAuthorityRow,
  type SettledWorktreeIdentity,
  WORKSPACE_AGGREGATE,
  type WorktreeOperationDatabase,
} from "./records.js";

const worktreeMutationResult = (
  database: WorktreeOperationDatabase,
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

const replayWorktreeMutation = (input: {
  readonly actorId?: string;
  readonly commandId: string;
  readonly database: WorktreeOperationDatabase;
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
  authority: RepositoryAuthorityRow,
  identity: SettledWorktreeIdentity,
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
  readonly authority: RepositoryAuthorityRow;
  readonly baseRevision: string;
  readonly branch: string;
  readonly commandId: string;
  readonly database: WorktreeOperationDatabase;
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
  database: WorktreeOperationDatabase,
  input: PrepareCreateInput,
  parameters: ExecutionWorktreeCreateParameters,
): PrepareMutationInput => {
  const authority = requireRepositoryAuthority(database, parameters);
  requireBranchUnused(database, parameters);
  const workspaceId = newId("workspace");
  return {
    actorId: input.actorId,
    authority,
    baseRevision: parameters.baseRevision,
    branch: parameters.branch ?? `maia/${workspaceId}`,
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
  database: WorktreeOperationDatabase,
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
  readonly identity: SettledWorktreeIdentity;
  readonly parameters: ExecutionWorktreeImportParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const importMutationInput = (
  database: WorktreeOperationDatabase,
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
  database: WorktreeOperationDatabase,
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
