import type { DatabaseSync } from "node:sqlite";

import type { SessionCreateParameters } from "@maiaos/protocol";
import type { AgentDefinitionSnapshot } from "@maiaos/protocol/agent-definition";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { SpawnClaim } from "../../spawn-caps/index.js";
import type { StoredSession } from "../projection/index.js";
import { requireActiveProject, statementWithBigInts } from "../record/index.js";
import type { NewSessionWorktree } from "../worktree/index.js";

/** The one SQLite connection a Session create reads and writes. */
export type CreateDatabase = DatabaseSync;

/** The worktree Workspace the Node prepared for a coding Session. */
export type CreateSessionWorktree = NewSessionWorktree & {
  readonly workspaceId: string;
};

/** A delegated child's parent, the grant ceiling the parent's caller named and what it claimed of the parent's depth and children for the spawn caps. */
export type SessionDelegation = {
  readonly boundHostAuthority: boolean;
  readonly boundPermission?: string;
  readonly claim: SpawnClaim;
  readonly parentSessionId: string;
};

export type CreateSessionInput = {
  readonly actorId: string;
  /**
   * A write that commits with the new Session or not at all, such as the
   * board claim a delegation makes. It throws to refuse the create.
   */
  readonly alongside?: (
    session: Pick<StoredSession, "id">,
    recordedAt: string,
  ) => void;
  /** The revision of `parameters.agentId` the Node checked the executor for. */
  readonly checkedAgentRevision?: string;
  readonly definitionSnapshot?: AgentDefinitionSnapshot;
  /** The parent a caller named for an executor Session, which may live on another Node, and the grant ceiling the Node admitted the child under. */
  readonly delegation?: SessionDelegation;
  readonly parameters: SessionCreateParameters;
  /** Stamped by the Node when a Session's own credential creates a child. */
  readonly parentSessionId?: string;
  readonly requestDigest: string;
  readonly worktree?: CreateSessionWorktree;
};

export type Creation = {
  readonly input: CreateSessionInput;
  readonly parameters: SessionCreateParameters;
  readonly recordedAt: string;
};

const workspaceSnapshotRowSchema = Schema.Struct({
  projectId: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
});
const decodeWorkspaceSnapshotRow = Schema.decodeUnknownSync(
  workspaceSnapshotRowSchema,
);

export const readWorkspaceSnapshot = (
  database: DatabaseSync,
  workspaceId: string,
): typeof workspaceSnapshotRowSchema.Type => {
  const row = statementWithBigInts(
    database,
    `SELECT project_id AS projectId, revision, state
     FROM workspaces WHERE workspace_id = ?`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
  const workspace = decodeWorkspaceSnapshotRow(row);
  if (workspace.state !== "ready") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace is not ready for a session.",
      true,
    );
  }
  requireActiveProject(database, workspace.projectId);
  return workspace;
};

export const requireUnchangedWorkspace = (
  database: DatabaseSync,
  session: StoredSession,
): void => {
  const workspace = readWorkspaceSnapshot(database, session.workspaceId);
  if (
    workspace.projectId !== session.projectId ||
    workspace.revision.toString() !== session.workspaceRevision
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace changed before the session was created.",
      true,
    );
  }
};

/**
 * A coding Session runs in the worktree Workspace the Node prepared from the
 * requested one; a reading Session runs in the requested Workspace itself.
 */
const requireMatchingWorktree = (
  parameters: SessionCreateParameters,
  worktree: CreateSessionWorktree | undefined,
): void => {
  if (
    (parameters.worktree === undefined) === (worktree === undefined) &&
    (worktree === undefined ||
      (worktree.sourceWorkspaceId === parameters.workspaceId &&
        worktree.baseRef === parameters.worktree?.baseRef &&
        worktree.branch ===
          (parameters.worktree?.branch ?? `maia/${worktree.workspaceId}`)))
  )
    return;
  throw makeNodeRuntimeError(
    "configuration_invalid",
    "A Node-prepared worktree is required for a coding Session.",
  );
};

/** The Workspace the Session joins: the worktree Workspace of a coding Session. */
export const workspaceFor = (
  database: DatabaseSync,
  input: {
    readonly parameters: SessionCreateParameters;
    readonly worktree?: CreateSessionWorktree;
  },
) => {
  const { parameters, worktree } = input;
  requireMatchingWorktree(parameters, worktree);
  if (worktree !== undefined)
    readWorkspaceSnapshot(database, parameters.workspaceId);
  return readWorkspaceSnapshot(
    database,
    worktree?.workspaceId ?? parameters.workspaceId,
  );
};
