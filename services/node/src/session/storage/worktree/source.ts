import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { requireActiveProject } from "../../../hold/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

/**
 * The registered repository a coding Session branches from: the focused
 * repository of the requested Workspace and its canonical checkout, where the
 * Project keeps its worktree setup and git-ignored files.
 */
export type SessionWorktreeSource = {
  readonly gitCommonDevice: bigint;
  readonly gitCommonDirectory: string;
  readonly gitCommonInode: bigint;
  readonly projectId: string;
  readonly projectRevision: string;
  readonly repositoryId: string;
  readonly rootDevice: bigint;
  readonly rootInode: bigint;
  readonly rootPath: string;
};

const sourceRowSchema = Schema.Struct({
  gitCommonDevice: Schema.BigIntFromString,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.BigIntFromString,
  projectId: Schema.String,
  projectRevision: Schema.BigInt,
  repositoryId: Schema.String,
  rootDevice: Schema.BigIntFromString,
  rootInode: Schema.BigIntFromString,
  rootPath: Schema.String,
  workspaceState: Schema.String,
});
const decodeSourceRow = Schema.decodeUnknownSync(sourceRowSchema);

const sourceSelect = `SELECT workspaces.project_id AS projectId,
    projects.revision AS projectRevision,
    repositories.repository_id AS repositoryId,
    repositories.root_path AS rootPath,
    repositories.root_device AS rootDevice,
    repositories.root_inode AS rootInode,
    repositories.git_common_directory AS gitCommonDirectory,
    repositories.git_common_device AS gitCommonDevice,
    repositories.git_common_inode AS gitCommonInode,
    workspaces.state AS workspaceState
  FROM workspaces
  JOIN projects ON projects.project_id = workspaces.project_id
  JOIN workspace_checkouts ON
    workspace_checkouts.workspace_id = workspaces.workspace_id
    AND workspace_checkouts.role = 'primary'
  JOIN repositories ON
    repositories.repository_id = workspace_checkouts.repository_id
  WHERE workspaces.workspace_id = ?`;

const sourceFromRow = (row: unknown): SessionWorktreeSource => {
  const { projectRevision, workspaceState, ...value } = decodeSourceRow(row);
  if (workspaceState !== "ready")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace is not ready for a session.",
      true,
    );
  return { ...value, projectRevision: projectRevision.toString() };
};

export const readSessionWorktreeSource = (
  database: DatabaseSync,
  workspaceId: string,
  purpose: "provision" | "read" = "read",
): SessionWorktreeSource => {
  const statement = database.prepare(sourceSelect);
  statement.setReadBigInts(true);
  const row = statement.get(workspaceId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  const source = sourceFromRow(row);
  if (purpose === "provision") requireActiveProject(database, source.projectId);
  return source;
};
