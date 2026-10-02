import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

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

type LaunchContextRow = {
  readonly gitCommonDevice: string;
  readonly gitCommonDirectory: string;
  readonly gitCommonInode: string;
  readonly rootDevice: string;
  readonly rootInode: string;
  readonly rootPath: string;
  readonly workingDirectory: string;
  readonly workspaceRevision: string;
};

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

const readLaunchContextRows = (
  database: DatabaseSync,
  workspaceId: string,
): readonly LaunchContextRow[] =>
  database
    .prepare(
      `SELECT checkout.path AS workingDirectory,
        repository.root_path AS rootPath,
        repository.root_device AS rootDevice,
        repository.root_inode AS rootInode,
        repository.git_common_directory AS gitCommonDirectory,
        repository.git_common_device AS gitCommonDevice,
        repository.git_common_inode AS gitCommonInode,
        CAST(workspace.revision AS TEXT) AS workspaceRevision
       FROM workspaces workspace
       JOIN workspace_checkouts checkout
         ON checkout.workspace_id = workspace.workspace_id
        AND checkout.role = 'primary' AND checkout.state = 'ready'
       JOIN repositories repository
         ON repository.repository_id = checkout.repository_id
       WHERE workspace.workspace_id = ? AND workspace.state = 'ready'
       LIMIT 2`,
    )
    .all(workspaceId) as unknown as readonly LaunchContextRow[];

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
