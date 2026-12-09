import type { DatabaseSync } from "node:sqlite";

import {
  EXECUTOR_IDS,
  isVendorExecutorId,
  type McpServerSpec,
  SESSION_EFFORT_LEVELS,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { activeServersNamed } from "../../mcp-servers/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import type { SessionEffort } from "./executor/index.js";
import {
  readToolSelection,
  readToolSelectionRevision,
  type SessionToolSelection,
} from "./tool-selection/index.js";

export type SessionActivationFailureReason =
  "activation_failed" | "activation_outcome_unknown" | "runtime_exited";

export type SessionActivationStatus =
  "failed" | "launching" | "queued" | "ready" | "recovering" | "stopped";

export type SessionPiProviderSelection = {
  readonly model: string;
  readonly poolId: string;
  readonly providerId: string;
};

/** What a host-authority Session fixed at creation: the vendor permission mode, when the caller passed one. */
export type SessionHostAuthority = { readonly permission?: string };

export type SessionRuntimeActivation = {
  /** `write` for a coding Session whose own worktree is still active. */
  readonly access: "read" | "write";
  readonly commandId: string;
  readonly createdAt: string;
  /**
   * No turn has reached the runtime, so it holds no conversation to reopen:
   * a resume opens a new one in its place.
   */
  readonly empty?: true;
  readonly executableVersion?: string;
  /** Present for vendor executor Sessions (runtime 'codex'). */
  readonly executor?: {
    readonly connectionId: string;
    /** The effort the Session fixed at creation; absent for the vendor default. */
    readonly effort?: SessionEffort;
    /** The instruction of the Agent revision the Session started from. */
    readonly instruction?: string;
    readonly kind: string;
    /** The selected MCP servers still active in the Node's registry, read at each launch. */
    readonly mcpServers?: readonly McpServerSpec[];
    /** The model a gateway Session fixed at creation. */
    readonly model?: string;
  };
  readonly failureReason?: SessionActivationFailureReason;
  /** Present for a host-authority Session (D-198): no Maia sandbox. */
  readonly hostAuthority?: SessionHostAuthority;
  readonly profile: "codex" | "pi-rpc";
  readonly provider?: SessionPiProviderSelection;
  readonly repositoryIdentity: {
    readonly gitCommonDevice: bigint;
    readonly gitCommonDirectory: string;
    readonly gitCommonInode: bigint;
    readonly rootDevice: bigint;
    readonly rootInode: bigint;
  };
  readonly runtime: "codex" | typeof EXECUTOR_IDS.pi;
  readonly runtimeSessionId?: string;
  readonly runtimeThreadId?: string;
  readonly sessionId: string;
  /** Where the Session starts inside `workingDirectory`, as it asked; absent for the root. */
  readonly startDirectory?: string;
  readonly status: SessionActivationStatus;
  /**
   * The Session's stop revision at the read of this activation. A later stop
   * moves the revision and makes the writes of this attempt stale.
   */
  readonly stopRevision?: string;
  /** The tool selection acquired with this launch's executor configuration. */
  readonly toolSelection?: SessionToolSelection;
  readonly toolSelectionRevision?: string;
  readonly updatedAt: string;
  readonly workingDirectory: string;
  readonly workspaceId: string;
};

const activationRowSchema = Schema.Struct({
  coding: Schema.Literals([0, 1]),
  commandId: Schema.String,
  createdAt: Schema.String,
  empty: Schema.Literals([0, 1]),
  executableVersion: Schema.NullOr(Schema.String),
  executorConnectionId: Schema.NullOr(Schema.String),
  executorEffort: Schema.NullOr(
    Schema.Literals(SESSION_EFFORT_LEVELS[EXECUTOR_IDS.codex]),
  ),
  executorKind: Schema.NullOr(Schema.String),
  executorModel: Schema.NullOr(Schema.String),
  failureReason: Schema.NullOr(
    Schema.Literals([
      "activation_failed",
      "activation_outcome_unknown",
      "runtime_exited",
    ]),
  ),
  gitCommonDevice: Schema.BigIntFromString,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.BigIntFromString,
  hostAuthority: Schema.Literals([0, 1]),
  model: Schema.NullOr(Schema.String),
  permission: Schema.NullOr(Schema.String),
  profile: Schema.Literals(["codex", "pi-rpc"]),
  providerId: Schema.NullOr(Schema.String),
  providerPoolId: Schema.NullOr(Schema.String),
  rootDevice: Schema.BigIntFromString,
  rootInode: Schema.BigIntFromString,
  runtime: Schema.Literals(["codex", EXECUTOR_IDS.pi]),
  runtimeSessionId: Schema.NullOr(Schema.String),
  runtimeThreadId: Schema.NullOr(Schema.String),
  sessionId: Schema.String,
  startDirectory: Schema.NullOr(Schema.String),
  status: Schema.Literals([
    "failed",
    "launching",
    "queued",
    "ready",
    "recovering",
    "stopped",
  ]),
  stopRevision: Schema.String,
  updatedAt: Schema.String,
  workingDirectory: Schema.String,
  workspaceId: Schema.String,
}).check(
  Schema.makeFilter(
    (value) => {
      const providerMissing =
        value.providerPoolId === null &&
        value.providerId === null &&
        value.model === null;
      const providerComplete =
        value.providerPoolId !== null &&
        value.providerId !== null &&
        value.model !== null;
      return (
        (value.runtime === "codex" &&
          value.profile === "codex" &&
          providerMissing) ||
        (value.runtime === EXECUTOR_IDS.pi &&
          value.profile === "pi-rpc" &&
          (providerComplete ||
            ((value.status === "failed" || value.status === "stopped") &&
              providerMissing)))
      );
    },
    { expected: "a correlated session runtime and profile" },
  ),
);
const decodeActivationRow = Schema.decodeUnknownSync(activationRowSchema);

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

const activationFromRow = (row: unknown): SessionRuntimeActivation => {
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
const activationSelect = `SELECT activation.session_id AS sessionId,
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

const instructionRowSchema = Schema.Struct({ instruction: Schema.String });
const decodeInstructionRow = Schema.decodeUnknownSync(instructionRowSchema);

/**
 * Adds the instruction of the Agent revision an executor Session started
 * from; Pi Sessions never read the Agent tables.
 */
const withAgentInstruction = (
  database: DatabaseSync,
  activation: SessionRuntimeActivation,
): SessionRuntimeActivation => {
  if (activation.executor === undefined) return activation;
  const row = database
    .prepare(
      `SELECT json_extract(revisions.spec_json, '$.instruction') AS instruction
       FROM session_agents AS bound JOIN agent_revisions AS revisions
         ON revisions.agent_id = bound.agent_id
        AND revisions.revision = bound.agent_revision
       WHERE bound.session_id = ?`,
    )
    .get(activation.sessionId);
  return row === undefined
    ? activation
    : {
        ...activation,
        executor: {
          ...activation.executor,
          instruction: decodeInstructionRow(row).instruction,
        },
      };
};

/**
 * Adds the MCP servers the Session selected that the registry still holds
 * active; this launch drops one removed since creation. It reads the revision
 * with the selection, so a later edit is newer than this launch.
 */
const activeToolSelection = (database: DatabaseSync, sessionId: string) => {
  const { mcpServers, ...selection } =
    readToolSelection(database, sessionId) ?? {};
  const servers =
    mcpServers === undefined
      ? undefined
      : activeServersNamed(database, mcpServers).map(({ name, transport }) => ({
          name,
          transport,
        }));
  return {
    revision: readToolSelectionRevision(database, sessionId),
    selection,
    servers,
  };
};

const withMcpServers = (
  database: DatabaseSync,
  activation: SessionRuntimeActivation,
): SessionRuntimeActivation => {
  if (
    activation.executor === undefined ||
    !isVendorExecutorId(activation.executor.kind)
  )
    return activation;
  const { revision, selection, servers } = activeToolSelection(
    database,
    activation.sessionId,
  );
  return {
    ...activation,
    executor: {
      ...activation.executor,
      ...(servers === undefined || servers.length === 0
        ? {}
        : { mcpServers: servers }),
    },
    toolSelection: {
      ...selection,
      ...(servers === undefined
        ? {}
        : { mcpServers: servers.map(({ name }) => name) }),
    },
    toolSelectionRevision: revision,
  };
};

const withExecutorInputs = (
  database: DatabaseSync,
  activation: SessionRuntimeActivation,
): SessionRuntimeActivation =>
  withMcpServers(database, withAgentInstruction(database, activation));

export const readSessionActivation = (
  database: DatabaseSync,
  sessionId: string,
): SessionRuntimeActivation | undefined => {
  const row = database
    .prepare(`${activationSelect} WHERE activation.session_id = ?`)
    .get(sessionId);
  return row === undefined
    ? undefined
    : withExecutorInputs(database, activationFromRow(row));
};

/** A stop fences sends and launches even before the Session has an activation. */
export const readSessionStopRevision = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT CAST(COALESCE(stop_revision, 0) AS TEXT) AS stopRevision
       FROM sessions WHERE session_id = ?`,
    )
    .get(sessionId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(Schema.Struct({ stopRevision: Schema.String }))(
        row,
      ).stopRevision;
};

export const listSessionActivations = (
  database: DatabaseSync,
  status: Exclude<SessionActivationStatus, "failed" | "stopped">,
  limit: number,
): readonly SessionRuntimeActivation[] =>
  database
    .prepare(
      `${activationSelect} WHERE activation.status = ?
       ORDER BY activation.created_at LIMIT ?`,
    )
    .all(status, limit)
    .map((row) => withExecutorInputs(database, activationFromRow(row)));

/**
 * The value every write of an activation row gives `updated_at`: the record
 * time, or a millisecond past the row's last value when the clock repeats or
 * steps back. The column always rises, so a value read earlier never matches
 * a row that a later write touched, which binds a recovery reason write to the
 * state it read. A Session has one row, created with it and never recreated.
 */
export const risingUpdatedAtSql = `max(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))`;
