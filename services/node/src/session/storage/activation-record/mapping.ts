import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  decodeActivationRow,
  type SessionRuntimeActivation,
} from "./schema.js";

const decodePersistedActivation = (
  row: unknown,
): ReturnType<typeof decodeActivationRow> => {
  try {
    return decodeActivationRow(row);
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session activation is invalid.",
    );
  }
};

const repositoryIdentityFromRow = (
  value: ReturnType<typeof decodeActivationRow>,
): SessionRuntimeActivation["repositoryIdentity"] => ({
  gitCommonDevice: value.gitCommonDevice,
  gitCommonDirectory: value.gitCommonDirectory,
  gitCommonInode: value.gitCommonInode,
  rootDevice: value.rootDevice,
  rootInode: value.rootInode,
});

const providerFromRow = (
  value: ReturnType<typeof decodeActivationRow>,
): Pick<SessionRuntimeActivation, "provider"> => {
  if (
    value.providerPoolId === null ||
    value.providerId === null ||
    value.model === null
  ) {
    return {};
  }
  return {
    provider: {
      model: value.model,
      poolId: value.providerPoolId,
      providerId: value.providerId,
    },
  };
};

const executorFromRow = (
  value: ReturnType<typeof decodeActivationRow>,
): Pick<SessionRuntimeActivation, "executor"> =>
  value.executorKind === null || value.executorConnectionId === null
    ? {}
    : {
        executor: {
          connectionId: value.executorConnectionId,
          ...(value.executorEffort === null
            ? {}
            : { effort: value.executorEffort }),
          kind: value.executorKind,
          ...(value.executorModel === null
            ? {}
            : { model: value.executorModel }),
        },
      };

const startDirectoryFromRow = (
  startDirectory: null | string,
): Pick<SessionRuntimeActivation, "startDirectory"> =>
  startDirectory === null ? {} : { startDirectory };

const runtimeIdsFromRow = (value: {
  readonly runtimeSessionId: null | string;
  readonly runtimeThreadId: null | string;
}): Pick<SessionRuntimeActivation, "runtimeSessionId" | "runtimeThreadId"> => ({
  ...(value.runtimeSessionId === null
    ? {}
    : { runtimeSessionId: value.runtimeSessionId }),
  ...(value.runtimeThreadId === null
    ? {}
    : { runtimeThreadId: value.runtimeThreadId }),
});

const hostAuthorityFromRow = (value: {
  readonly hostAuthority: number;
  readonly permission: null | string;
}): Pick<SessionRuntimeActivation, "hostAuthority"> =>
  value.hostAuthority === 1
    ? {
        hostAuthority:
          value.permission === null ? {} : { permission: value.permission },
      }
    : {};

export const activationFromRow = (row: unknown): SessionRuntimeActivation => {
  const value = decodePersistedActivation(row);
  return {
    access: value.coding === 1 ? "write" : "read",
    commandId: value.commandId,
    createdAt: value.createdAt,
    ...(value.empty === 1 ? { empty: true } : {}),
    ...(value.executableVersion === null
      ? {}
      : { executableVersion: value.executableVersion }),
    ...executorFromRow(value),
    ...(value.failureReason === null
      ? {}
      : { failureReason: value.failureReason }),
    ...hostAuthorityFromRow(value),
    profile: value.profile,
    ...providerFromRow(value),
    runtime: value.runtime,
    ...runtimeIdsFromRow(value),
    repositoryIdentity: repositoryIdentityFromRow(value),
    sessionId: value.sessionId,
    ...startDirectoryFromRow(value.startDirectory),
    status: value.status,
    stopRevision: value.stopRevision,
    updatedAt: value.updatedAt,
    workingDirectory: value.workingDirectory,
    workspaceId: value.workspaceId,
  };
};

/**
 * A Maia-created or imported worktree checkout has its own root identity;
 * a canonical checkout shares the registered repository's.
 */
export const activationSelect = `SELECT activation.session_id AS sessionId,
  activation.command_id AS commandId, activation.runtime, activation.profile,
  sessions.workspace_id AS workspaceId,
  sessions.start_directory AS startDirectory,
  CAST(COALESCE(sessions.stop_revision, 0) AS TEXT) AS stopRevision,
  sessions.host_authority AS hostAuthority,
  sessions.permission_mode AS permission,
  activation.status, activation.working_directory AS workingDirectory,
  activation.provider_pool_id AS providerPoolId,
  activation.provider_id AS providerId, activation.model,
  activation.runtime_thread_id AS runtimeThreadId,
  activation.runtime_session_id AS runtimeSessionId,
  activation.executable_version AS executableVersion,
  activation.failure_reason AS failureReason,
  binding.executor AS executorKind,
  binding.connection_id AS executorConnectionId,
  binding.effort AS executorEffort,
  binding.model AS executorModel,
  activation.created_at AS createdAt, activation.updated_at AS updatedAt,
  COALESCE(worktree_identity.root_device, repositories.root_device) AS rootDevice,
  COALESCE(worktree_identity.root_inode, repositories.root_inode) AS rootInode,
  repositories.git_common_directory AS gitCommonDirectory,
  repositories.git_common_device AS gitCommonDevice,
  repositories.git_common_inode AS gitCommonInode,
  EXISTS (SELECT 1 FROM session_worktrees
    WHERE session_worktrees.session_id = activation.session_id
      AND session_worktrees.state = 'active') AS coding,
  NOT EXISTS (SELECT 1 FROM session_turns
    WHERE session_turns.session_id = activation.session_id
      AND (session_turns.runtime_turn_id IS NOT NULL OR
        session_turns.state NOT IN ('queued', 'failed'))
      AND activation.runtime_thread_id IS NOT NULL
      AND session_turns.runtime_thread_id = activation.runtime_thread_id
      AND session_turns.activation_command_id = activation.command_id) AS empty
  FROM session_runtime_activations AS activation
  JOIN sessions ON sessions.session_id = activation.session_id
  LEFT JOIN session_current_binding AS binding
    ON binding.session_id = activation.session_id
  JOIN workspace_checkouts ON
    workspace_checkouts.workspace_id = sessions.workspace_id AND
    workspace_checkouts.role = 'primary'
  JOIN repositories ON
    repositories.repository_id = workspace_checkouts.repository_id
  LEFT JOIN execution_worktree_identities AS worktree_identity ON
    worktree_identity.checkout_id = workspace_checkouts.checkout_id AND
    worktree_identity.lifecycle_state = 'ready'`;
