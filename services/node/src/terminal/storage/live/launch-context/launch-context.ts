import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import { storedRowDecoder } from "../../../../storage/row/index.js";

export type LiveTerminalLaunchContext = {
  readonly gitCommonDirectory: string;
  readonly gitCommonDirectoryIdentity: {
    readonly device: bigint;
    readonly inode: bigint;
  };
  readonly rootIdentity: {
    readonly device: bigint;
    readonly inode: bigint;
  };
  readonly rootPath: string;
  readonly workingDirectory: string;
  readonly workspaceRevision: string;
};

const launchContextRowSchema = Schema.Struct({
  gitCommonDevice: Schema.String,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.String,
  rootDevice: Schema.String,
  rootInode: Schema.String,
  rootPath: Schema.String,
  workingDirectory: Schema.String,
  workspaceRevision: Schema.String,
});
const decodeLaunchContextRow = storedRowDecoder(launchContextRowSchema, {
  key: "workspace_id",
  table: "workspace_checkouts joined with repositories",
});

type LaunchContextRow = typeof launchContextRowSchema.Type;

const launchContextFromRow = (context: LaunchContextRow) => ({
  gitCommonDirectory: context.gitCommonDirectory,
  gitCommonDirectoryIdentity: {
    device: BigInt(context.gitCommonDevice),
    inode: BigInt(context.gitCommonInode),
  },
  rootIdentity: {
    device: BigInt(context.rootDevice),
    inode: BigInt(context.rootInode),
  },
  rootPath: context.rootPath,
  workingDirectory: context.workingDirectory,
  workspaceRevision: context.workspaceRevision,
});

const SELECT_LAUNCH_CONTEXT_SQL = `SELECT checkout.path AS workingDirectory,
    COALESCE(worktree.root_path, repository.root_path) AS rootPath,
    COALESCE(worktree.root_device, repository.root_device) AS rootDevice,
    COALESCE(worktree.root_inode, repository.root_inode) AS rootInode,
    COALESCE(worktree.git_common_directory,
      repository.git_common_directory) AS gitCommonDirectory,
    COALESCE(worktree.git_common_device,
      repository.git_common_device) AS gitCommonDevice,
    COALESCE(worktree.git_common_inode,
      repository.git_common_inode) AS gitCommonInode,
    CAST(workspace.revision AS TEXT) AS workspaceRevision
   FROM workspaces workspace
   JOIN workspace_checkouts checkout
     ON checkout.workspace_id = workspace.workspace_id
    AND checkout.role = 'primary' AND checkout.state = 'ready'
   JOIN repositories repository
     ON repository.repository_id = checkout.repository_id
   LEFT JOIN execution_worktree_identities worktree
     ON worktree.checkout_id = checkout.checkout_id
    AND worktree.lifecycle_state = 'ready'
   WHERE workspace.workspace_id = ? AND workspace.state = 'ready'
   LIMIT 2`;

/**
 * A Terminal opens in the Workspace's primary checkout: the Project's root,
 * or its worktree, whose own root identity a ready worktree record holds.
 */
const readLaunchContextRows = (
  database: DatabaseSync,
  workspaceId: string,
): readonly LaunchContextRow[] =>
  database
    .prepare(SELECT_LAUNCH_CONTEXT_SQL)
    .all(workspaceId)
    .map((row) => decodeLaunchContextRow(row));

export const readLiveTerminalLaunchContext = (
  database: DatabaseSync,
  workspaceId: string,
): LiveTerminalLaunchContext => {
  const rows = readLaunchContextRows(database, workspaceId);
  if (rows.length !== 1) {
    throw makeNodeRuntimeError(
      rows.length === 0 ? "resource_not_found" : "storage_corrupt",
      "The workspace primary checkout is unavailable or ambiguous.",
    );
  }
  const [context] = rows;
  if (context === undefined) throw new TypeError("unreachable");
  return launchContextFromRow(context);
};
