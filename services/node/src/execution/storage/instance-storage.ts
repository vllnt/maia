import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  EXECUTION_SCHEMA_VERSION,
  type ExecutionInstance,
  executionInstanceSchema,
  LOCAL_HOST_PROFILE_ID,
  LOCAL_HOST_PROVIDER_ID,
} from "@maiaos/protocol";
import { LOCAL_WORKTREE_PROFILE_ID } from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { showWorkspace } from "../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const countRowSchema = Schema.Struct({ count: Schema.BigInt });
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);

const count = (database: DatabaseSync, sql: string, value: string): bigint =>
  decodeCountRow(statementWithBigInts(database, sql).get(value)).count;

export const hasActiveSession = (
  database: DatabaseSync,
  workspaceId: string,
): boolean =>
  count(
    database,
    `SELECT count(*) AS count FROM sessions
     WHERE workspace_id = ? AND state NOT IN ('stopped', 'failed')`,
    workspaceId,
  ) > 0n;

export const hasPlacement = (
  database: DatabaseSync,
  workspaceId: string,
): boolean =>
  count(
    database,
    "SELECT count(*) AS count FROM execution_placements WHERE workspace_id = ?",
    workspaceId,
  ) > 0n;

export const hasActiveInstanceOperation = (
  database: DatabaseSync,
  instanceId: string,
): boolean =>
  count(
    database,
    "SELECT count(*) AS count FROM execution_active_operations WHERE instance_id = ?",
    instanceId,
  ) > 0n;

/** Refuses a discard when any Session, in any state, uses the Workspace. */
export const requireUnreferencedWorkspace = (
  database: DatabaseSync,
  workspaceId: string,
): void => {
  const referenced =
    count(
      database,
      "SELECT count(*) AS count FROM sessions WHERE workspace_id = ?",
      workspaceId,
    ) > 0n;
  if (!referenced) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "A Session uses the Workspace, so its worktree stays.",
  );
};

const instanceRowSchema = Schema.Struct({
  id: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
  workspaceId: Schema.String,
});
const instanceLaunchRowSchema = Schema.Struct({
  profileId: Schema.String,
  rootPath: Schema.String,
  workspaceId: Schema.String,
});
const worktreeBindIdentityRowSchema = Schema.Struct({
  gitCommonDevice: Schema.String,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.String,
  rootDevice: Schema.String,
  rootInode: Schema.String,
  rootPath: Schema.String,
});
const decodeWorktreeBindIdentityRow = Schema.decodeUnknownSync(
  worktreeBindIdentityRowSchema,
);
const decodeInstanceRow = Schema.decodeUnknownSync(instanceRowSchema);

const checkoutRowSchema = Schema.Struct({
  checkoutFolderId: Schema.String,
  mode: Schema.String,
  rootPath: Schema.String,
  state: Schema.String,
});
const decodeCheckoutRow = Schema.decodeUnknownSync(checkoutRowSchema);

const bindIdentityRowSchema = Schema.Struct({
  gitCommonDevice: Schema.String,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.String,
  rootDevice: Schema.String,
  rootInode: Schema.String,
  rootPath: Schema.String,
});
const decodeBindIdentityRow = Schema.decodeUnknownSync(bindIdentityRowSchema);

export type WorkspaceFolderBindIdentity = {
  readonly gitCommonDirectory: string;
  readonly gitCommonDirectoryIdentity: {
    readonly device: bigint;
    readonly inode: bigint;
  };
  readonly rootIdentity: { readonly device: bigint; readonly inode: bigint };
  readonly rootPath: string;
};

const toInstance = (row: typeof instanceRowSchema.Type): ExecutionInstance =>
  executionInstanceSchema.parse({
    id: row.id,
    profileId: LOCAL_HOST_PROFILE_ID,
    providerId: LOCAL_HOST_PROVIDER_ID,
    revision: row.revision.toString(),
    schemaVersion: EXECUTION_SCHEMA_VERSION,
    state: row.state,
    workspaceId: row.workspaceId,
  });

const selectBindIdentity = (
  database: DatabaseSync,
  workspaceId: string,
): unknown =>
  statementWithBigInts(
    database,
    `SELECT checkout.path AS rootPath,
       repository.git_common_directory AS gitCommonDirectory,
       repository.root_device AS rootDevice,
       repository.root_inode AS rootInode,
       repository.git_common_device AS gitCommonDevice,
       repository.git_common_inode AS gitCommonInode
     FROM checkout_folders AS checkout
     JOIN repositories AS repository
       ON repository.repository_id = checkout.repository_id
     WHERE checkout.workspace_id = ? AND checkout.role = 'primary'`,
  ).get(workspaceId);

const toBindIdentity = (row: unknown): WorkspaceFolderBindIdentity => {
  const identity = decodeBindIdentityRow(row);
  return {
    gitCommonDirectory: identity.gitCommonDirectory,
    gitCommonDirectoryIdentity: {
      device: BigInt(identity.gitCommonDevice),
      inode: BigInt(identity.gitCommonInode),
    },
    rootIdentity: {
      device: BigInt(identity.rootDevice),
      inode: BigInt(identity.rootInode),
    },
    rootPath: identity.rootPath,
  };
};

export const readWorkspaceFolderBindIdentity = (
  database: DatabaseSync,
  workspaceId: string,
): WorkspaceFolderBindIdentity => {
  const row = selectBindIdentity(database, workspaceId);
  if (row !== undefined) return toBindIdentity(row);
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The workspace has no registered primary folder identity.",
  );
};

export type ExecutionInstanceLaunchIdentity = WorkspaceFolderBindIdentity & {
  readonly instanceId: string;
  readonly workspaceId: string;
};

const readWorktreeBindIdentity = (
  database: DatabaseSync,
  instanceId: string,
): WorkspaceFolderBindIdentity => {
  const row = database
    .prepare(
      `SELECT root_path AS rootPath, root_device AS rootDevice,
       root_inode AS rootInode, git_common_directory AS gitCommonDirectory,
       git_common_device AS gitCommonDevice,
       git_common_inode AS gitCommonInode
       FROM execution_worktree_identities
       WHERE instance_id = ? AND lifecycle_state = 'ready'`,
    )
    .get(instanceId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The worktree execution identity is unavailable.",
    );
  return toBindIdentity(decodeWorktreeBindIdentityRow(row));
};

const launchBindIdentity = (
  database: DatabaseSync,
  instance: typeof instanceLaunchRowSchema.Type,
  instanceId: string,
): WorkspaceFolderBindIdentity =>
  instance.profileId === LOCAL_WORKTREE_PROFILE_ID
    ? readWorktreeBindIdentity(database, instanceId)
    : readWorkspaceFolderBindIdentity(database, instance.workspaceId);

export const readExecutionInstanceLaunchIdentity = (
  database: DatabaseSync,
  instanceId: string,
): ExecutionInstanceLaunchIdentity => {
  const row = database
    .prepare(
      `SELECT workspace_id AS workspaceId, root_path AS rootPath,
       profile_id AS profileId FROM execution_instances
       WHERE instance_id = ? AND state = 'folder-bound'`,
    )
    .get(instanceId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The execution command instance is unavailable.",
    );
  const instance = Schema.decodeUnknownSync(instanceLaunchRowSchema)(row);
  const identity = launchBindIdentity(database, instance, instanceId);
  if (identity.rootPath !== instance.rootPath)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The execution instance folder identity is inconsistent.",
    );
  return { ...identity, instanceId, workspaceId: instance.workspaceId };
};

export const findExecutionInstanceForWorkspace = (
  database: DatabaseSync,
  workspaceId: string,
): ExecutionInstance | undefined => {
  const row = statementWithBigInts(
    database,
    `SELECT instance_id AS id, workspace_id AS workspaceId, state, revision
     FROM execution_instances
     WHERE workspace_id = ? AND profile_id = ?`,
  ).get(workspaceId, LOCAL_HOST_PROFILE_ID);
  return row === undefined ? undefined : toInstance(decodeInstanceRow(row));
};

const requireCanonicalPrimaryCheckout = (
  database: DatabaseSync,
  workspaceId: string,
): { readonly checkoutFolderId: string; readonly rootPath: string } => {
  const row = statementWithBigInts(
    database,
    `SELECT checkout_folder_id AS checkoutFolderId, path AS rootPath,
       folder_mode AS mode, state
     FROM checkout_folders
     WHERE workspace_id = ? AND role = 'primary'`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace has no primary checkout to bind.",
    );
  }
  const checkout = decodeCheckoutRow(row);
  if (checkout.mode !== "canonical" || checkout.state !== "ready") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace primary checkout is not a registered canonical folder.",
    );
  }
  return {
    checkoutFolderId: checkout.checkoutFolderId,
    rootPath: checkout.rootPath,
  };
};

const folderBoundInstance = (workspaceId: string): ExecutionInstance =>
  executionInstanceSchema.parse({
    id: `exec_${randomUUID().replaceAll("-", "")}`,
    profileId: LOCAL_HOST_PROFILE_ID,
    providerId: LOCAL_HOST_PROVIDER_ID,
    revision: "1",
    schemaVersion: EXECUTION_SCHEMA_VERSION,
    state: "folder-bound",
    workspaceId,
  });

const insertInstanceRevision = (
  database: DatabaseSync,
  instanceId: string,
): void => {
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES ('execution_instance', ?, 1)`,
    )
    .run(instanceId);
};

const insertInstance = (input: {
  readonly checkoutFolderId: string;
  readonly database: DatabaseSync;
  readonly instance: ExecutionInstance;
  readonly recordedAt: string;
  readonly rootPath: string;
}): void => {
  input.database
    .prepare(
      `INSERT INTO execution_instances(
        instance_id, workspace_id, checkout_folder_id, root_path, profile_id,
        provider_id, state, unavailable_reason, revision, created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'registered_workspace_folder', 1, ?, ?)`,
    )
    .run(
      input.instance.id,
      input.instance.workspaceId,
      input.checkoutFolderId,
      input.rootPath,
      input.instance.profileId,
      input.instance.providerId,
      input.instance.state,
      input.recordedAt,
      input.recordedAt,
    );
  insertInstanceRevision(input.database, input.instance.id);
};

export const bindExecutionInstanceForWorkspace = (
  database: DatabaseSync,
  workspaceId: string,
  recordedAt: string,
): ExecutionInstance => {
  const existing = findExecutionInstanceForWorkspace(database, workspaceId);
  if (existing !== undefined) return existing;
  const workspace = showWorkspace(database, workspaceId).workspace;
  if (workspace.state !== "ready" || workspace.kind !== "local-main") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace is not a ready local-main folder bind target.",
    );
  }
  const checkout = requireCanonicalPrimaryCheckout(database, workspaceId);
  const instance = folderBoundInstance(workspaceId);
  insertInstance({
    checkoutFolderId: checkout.checkoutFolderId,
    database,
    instance,
    recordedAt,
    rootPath: checkout.rootPath,
  });
  return instance;
};

/**
 * The database keeps one worktree checkout per repository branch, and a pruned
 * worktree keeps its record. This check refuses a branch a caller names when a
 * checkout already holds it, by name, before any write.
 */
export const requireBranchUnused = (
  database: DatabaseSync,
  input: { readonly branch?: string; readonly repositoryId: string },
): void => {
  if (input.branch === undefined) return;
  const live = database
    .prepare(
      `SELECT 1 FROM checkout_folders
       WHERE repository_id = ? AND branch = ? AND folder_mode = 'git-worktree'
         AND state IN ('provisioning', 'ready', 'removing')`,
    )
    .get(input.repositoryId, input.branch);
  if (live === undefined) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    `The branch ${input.branch} is already used by a worktree of this repository.`,
  );
};
