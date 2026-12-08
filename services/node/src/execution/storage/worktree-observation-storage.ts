import type { DatabaseSync, StatementSync } from "node:sqlite";

import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

export type ImportedWorktreeIdentity = {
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

export type ExecutionWorktreeStoredIdentity = ImportedWorktreeIdentity & {
  readonly baseRevision: string;
  readonly checkoutFolderId: string;
  readonly instanceId: string;
  readonly lifecycleState:
    "missing" | "moved" | "ready" | "removed" | "removing";
  readonly ownershipKind: "imported" | "maia-created";
  readonly repositoryId: string;
  readonly workspaceId: string;
};

export type ExecutionWorktreeObservation =
  | { readonly identity: ImportedWorktreeIdentity; readonly state: "ready" }
  | { readonly state: "missing" | "moved" };

const identityRowSchema = Schema.Struct({
  baseRevision: Schema.String,
  branch: Schema.String,
  checkoutFolderId: Schema.String,
  dirty: Schema.BigInt,
  gitCommonDevice: Schema.String,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.String,
  gitDirectory: Schema.String,
  gitDirectoryDevice: Schema.String,
  gitDirectoryInode: Schema.String,
  headRevision: Schema.String,
  instanceId: Schema.String,
  lifecycleState: Schema.Literals([
    "missing",
    "moved",
    "ready",
    "removed",
    "removing",
  ]),
  ownershipKind: Schema.Literals(["imported", "maia-created"]),
  repositoryId: Schema.String,
  rootDevice: Schema.String,
  rootInode: Schema.String,
  rootPath: Schema.String,
  workspaceId: Schema.String,
});
const decodeIdentityRow = Schema.decodeUnknownSync(identityRowSchema);

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const readIdentity = (database: DatabaseSync, workspaceId: string) => {
  const row = statementWithBigInts(
    database,
    `SELECT checkout_folder_id AS checkoutFolderId, workspace_id AS workspaceId,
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

const storedDirectoryIdentity = (device: string, inode: string) => ({
  device: BigInt(device),
  inode: BigInt(inode),
});

const storedIdentity = (
  row: ReturnType<typeof readIdentity>,
): ExecutionWorktreeStoredIdentity => ({
  baseRevision: row.baseRevision,
  branch: row.branch,
  checkoutFolderId: row.checkoutFolderId,
  dirty: row.dirty === 1n,
  gitCommonDirectory: row.gitCommonDirectory,
  gitCommonDirectoryIdentity: storedDirectoryIdentity(
    row.gitCommonDevice,
    row.gitCommonInode,
  ),
  gitDirectory: row.gitDirectory,
  gitDirectoryIdentity: storedDirectoryIdentity(
    row.gitDirectoryDevice,
    row.gitDirectoryInode,
  ),
  headRevision: row.headRevision,
  instanceId: row.instanceId,
  lifecycleState: row.lifecycleState,
  ownershipKind: row.ownershipKind,
  repositoryId: row.repositoryId,
  rootIdentity: storedDirectoryIdentity(row.rootDevice, row.rootInode),
  rootPath: row.rootPath,
  workspaceId: row.workspaceId,
});

export const readExecutionWorktreeIdentity = (
  database: DatabaseSync,
  workspaceId: string,
): ExecutionWorktreeStoredIdentity =>
  storedIdentity(readIdentity(database, workspaceId));

const sameObservedIdentity = (
  current: ExecutionWorktreeStoredIdentity,
  observed: ImportedWorktreeIdentity,
): boolean =>
  current.rootPath === observed.rootPath &&
  current.rootIdentity.device === observed.rootIdentity.device &&
  current.rootIdentity.inode === observed.rootIdentity.inode &&
  current.gitDirectory === observed.gitDirectory &&
  current.gitDirectoryIdentity.device ===
    observed.gitDirectoryIdentity.device &&
  current.gitDirectoryIdentity.inode === observed.gitDirectoryIdentity.inode &&
  current.gitCommonDirectory === observed.gitCommonDirectory &&
  current.gitCommonDirectoryIdentity.device ===
    observed.gitCommonDirectoryIdentity.device &&
  current.gitCommonDirectoryIdentity.inode ===
    observed.gitCommonDirectoryIdentity.inode &&
  current.branch === observed.branch;

type ReadyObservationWrite = {
  readonly current: ExecutionWorktreeStoredIdentity;
  readonly database: DatabaseSync;
  readonly identity: ImportedWorktreeIdentity;
  readonly recordedAt: string;
};

const updateObservedCheckout = (input: ReadyObservationWrite): void => {
  input.database
    .prepare(
      `UPDATE checkout_folders SET head_revision = ?, dirty = ?,
       revision = revision + 1, updated_at = ?
       WHERE checkout_folder_id = ? AND state = 'ready'`,
    )
    .run(
      input.identity.headRevision,
      input.identity.dirty ? 1 : 0,
      input.recordedAt,
      input.current.checkoutFolderId,
    );
};

const recordReadyObservation = (input: ReadyObservationWrite): void => {
  const lifecycle = sameObservedIdentity(input.current, input.identity)
    ? "ready"
    : "moved";
  input.database
    .prepare(
      `UPDATE execution_worktree_identities SET lifecycle_state = ?,
       head_revision = ?, dirty = ?, revision = revision + 1,
       observed_at = ?, updated_at = ?
       WHERE workspace_id = ? AND lifecycle_state = 'ready'`,
    )
    .run(
      lifecycle,
      input.identity.headRevision,
      input.identity.dirty ? 1 : 0,
      input.recordedAt,
      input.recordedAt,
      input.current.workspaceId,
    );
  if (lifecycle === "ready") updateObservedCheckout(input);
};

type RecordWorktreeObservationInput = {
  readonly database: DatabaseSync;
  readonly observation: ExecutionWorktreeObservation;
  readonly recordedAt: string;
  readonly workspaceId: string;
};

export const recordExecutionWorktreeObservation = (
  input: RecordWorktreeObservationInput,
): ExecutionWorktreeStoredIdentity => {
  const current = readExecutionWorktreeIdentity(
    input.database,
    input.workspaceId,
  );
  if (current.lifecycleState !== "ready") return current;
  if (input.observation.state === "ready") {
    recordReadyObservation({
      ...input,
      current,
      identity: input.observation.identity,
    });
  } else {
    input.database
      .prepare(
        `UPDATE execution_worktree_identities SET lifecycle_state = ?,
         revision = revision + 1, observed_at = ?, updated_at = ?
         WHERE workspace_id = ? AND lifecycle_state = 'ready'`,
      )
      .run(
        input.observation.state,
        input.recordedAt,
        input.recordedAt,
        input.workspaceId,
      );
  }
  return readExecutionWorktreeIdentity(input.database, input.workspaceId);
};
