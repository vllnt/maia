import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  EXECUTION_SCHEMA_VERSION,
  LOCAL_HOST_PROVIDER_ID,
} from "@maiaos/protocol";
import {
  EXECUTION_WORKTREE_SCHEMA_VERSION,
  type ExecutionWorktreeFailure,
  type ExecutionWorktreeInstance,
  executionWorktreeInstanceSchema,
  type ExecutionWorktreeOperation,
  executionWorktreeOperationSchema,
  LOCAL_WORKTREE_PROFILE_ID,
} from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { PersistedCommandResult } from "../../../storage/journal/index.js";

/** The database handle every worktree operation storage module takes. */
export type WorktreeOperationDatabase = DatabaseSync;

export type SettledWorktreeIdentity = {
  readonly branch: string;
  readonly dirty: boolean;
  readonly gitCommonDirectory: string;
  readonly gitCommonDirectoryIdentity: {
    readonly device: bigint;
    readonly inode: bigint;
  };
  readonly gitDirectory: string;
  readonly gitDirectoryIdentity: {
    readonly device: bigint;
    readonly inode: bigint;
  };
  readonly headRevision: string;
  readonly rootIdentity: { readonly device: bigint; readonly inode: bigint };
  readonly rootPath: string;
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

export type ExecutionWorktreeClaim =
  | { readonly kind: "claimed"; readonly launch: ExecutionWorktreeLaunch }
  | {
      readonly kind: "not-dispatchable";
      readonly operation: ExecutionWorktreeOperation;
    };

export type ExecutionWorktreeSettlement =
  | { readonly failure: ExecutionWorktreeFailure; readonly state: "failed" }
  | { readonly identity: SettledWorktreeIdentity; readonly state: "succeeded" }
  | { readonly state: "cleanup_unknown" }
  | { readonly state: "outcome_unknown" };

export const ACTOR_ID = "actor_local_user";
export const WORKSPACE_AGGREGATE = "workspace";
export const nullValue: null = JSON.parse("null");
export const MAX_IN_FLIGHT_WORKTREE_OPERATIONS = 128;

export const newId = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

export const statementWithBigInts = (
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
export const decodeLaunchRow = Schema.decodeUnknownSync(launchRowSchema);

const repositoryAuthorityRowSchema = Schema.Struct({
  gitCommonDevice: Schema.String,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.String,
  projectId: Schema.String,
  projectRevision: Schema.BigInt,
  rootPath: Schema.String,
});
export type RepositoryAuthorityRow = typeof repositoryAuthorityRowSchema.Type;
export const decodeRepositoryAuthorityRow = Schema.decodeUnknownSync(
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
export type IdentityRow = typeof identityRowSchema.Type;
export const decodeIdentityRow = Schema.decodeUnknownSync(identityRowSchema);

export const instanceRevisionRowSchema = Schema.Struct({
  revision: Schema.BigInt,
});

const worktreeInstanceRowSchema = Schema.Struct({
  id: Schema.String,
  revision: Schema.BigInt,
});
const decodeWorktreeInstanceRow = Schema.decodeUnknownSync(
  worktreeInstanceRowSchema,
);

export const operationSelect = `SELECT operation_id AS id, command_id AS commandId,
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

export const toOperation = (row: unknown): ExecutionWorktreeOperation =>
  executionWorktreeOperationSchema.parse(
    operationProjection(decodeOperationRow(row)),
  );

export const toWorktreeInstance = (
  row: unknown,
  workspaceId: string,
): ExecutionWorktreeInstance => {
  const decoded = decodeWorktreeInstanceRow(row);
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

export const operationIdFromCommand = (
  result: PersistedCommandResult,
): string => {
  try {
    return decodePreparedPayload(JSON.parse(result.resultJson)).operationId;
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted worktree operation receipt is invalid.",
    );
  }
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

export const decodeLaunch = (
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
