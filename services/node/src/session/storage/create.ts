import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type AgentRecord,
  EXECUTOR_IDS,
  SESSION_SCHEMA_VERSION,
  type SessionCreateParameters,
  sessionCreateParametersSchema,
  type SessionCreateResult,
  sessionCreateResultSchema,
  type SessionRole,
  sessionSchema,
} from "@maiaos/protocol";
import {
  type AgentDefinitionSnapshot,
  agentDefinitionSnapshotSchema,
} from "@maiaos/protocol/agent-definition";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  createGoalCommandId,
  PERSON_ACTOR_ID,
  requirePersonWhilePaused,
  setGoalInCreate,
} from "../../goal/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  createsWritingSession,
  guardAdmitsChildOf,
  insertSessionLineage,
  MANAGER_OWNER_LABEL,
  readSessionLineage,
  requireChildAdmission,
  requireLiveParent,
  requireManagerSlot,
  type SessionLineage,
} from "../../session-guard/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { markSessionActivity } from "../activity/index.js";
import { ensureDefaultTrigger } from "../parent-wake/storage/index.js";
import {
  capsAdmitChildAt,
  requireSessionChildCaps,
  requireSpawnCaps,
  type SpawnClaim,
} from "../spawn-caps/index.js";

import {
  agentExecutor,
  insertSessionAgent,
  insertSessionExecutorBinding,
  requireBindableConnection,
  requireHostAccount,
  requireSessionAgent,
  selectExecutorConnection,
  type SessionExecutor,
  withEffort,
} from "./executor/index.js";
import { createSessionMailbox } from "./mailbox/index.js";
import { persistToolSelection } from "./tool-selection/index.js";

/** The selection a create that names none takes (UXF-8-r1); the executor scope owns the binding it reads. */
export { readSessionDefaults } from "./executor/index.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "./projection/index.js";
import {
  forkSessionTitle,
  managerSessionTitle,
  requireSessionAdmission,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
  statementWithBigInts,
} from "./record/index.js";
import {
  insertSessionWorktree,
  type NewSessionWorktree,
} from "./worktree/index.js";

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

const workspaceSnapshotRowSchema = Schema.Struct({
  projectId: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
});
const decodeWorkspaceSnapshotRow = Schema.decodeUnknownSync(
  workspaceSnapshotRowSchema,
);

const newSessionId = (): string =>
  `session_${randomUUID().replaceAll("-", "")}`;

/** An archived Project takes no new Session until a person restores it. */
const requireActiveProject = (
  database: DatabaseSync,
  projectId: string,
): void => {
  const archived = database
    .prepare(
      "SELECT 1 FROM projects WHERE project_id = ? AND archived_at IS NOT NULL",
    )
    .get(projectId);
  if (archived !== undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Project is archived; restore it (maia project restore) before starting a Session in it.",
    );
};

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

/** A new coding Session's worktree: active, its setup not yet run. */
const newWorktreeProjection = (
  worktree: CreateSessionWorktree | undefined,
): Pick<StoredSession, "worktree"> =>
  worktree === undefined
    ? {}
    : {
        worktree: {
          baseRef: worktree.baseRef,
          baseRevision: worktree.baseRevision,
          branch: worktree.branch,
          setup: worktree.setupCommand === undefined ? "none" : "pending",
          ...(worktree.workerSkills ? { skills: [] } : {}),
          state: "active",
        },
      };

/** What `session.created` records about the worktree Maia made. */
const createdWorktreePayload = (session: StoredSession) =>
  session.worktree === undefined
    ? {}
    : {
        worktree: {
          baseRef: session.worktree.baseRef,
          baseRevision: session.worktree.baseRevision,
          branch: session.worktree.branch,
        },
      };

/** The directory a host-authority Session launches in: the requested one, else the Workspace's primary checkout. */
const hostLaunchDirectory = (
  database: DatabaseSync,
  session: StoredSession,
  parameters: SessionCreateParameters,
): string | undefined => {
  if (session.containment === undefined) return undefined;
  if (parameters.cwd !== undefined) return parameters.cwd;
  const row = database
    .prepare(
      `SELECT path FROM workspace_checkouts
       WHERE workspace_id = ? AND role = 'primary' AND state = 'ready'`,
    )
    .get(session.workspaceId);
  return typeof row?.path === "string" ? row.path : undefined;
};

/** What `session.created` records for a host-authority Session: who authorized it, the mode, where it launches and its permission mode. */
const createdHostPayload = (
  session: StoredSession,
  parameters: Pick<SessionCreateParameters, "permission">,
  host: { readonly actorId: string; readonly cwd?: string },
) =>
  session.containment === undefined
    ? {}
    : {
        authorizedBy: host.actorId,
        containment: session.containment,
        ...(host.cwd === undefined ? {} : { cwd: host.cwd }),
        ...(parameters.permission === undefined
          ? {}
          : { permission: parameters.permission }),
      };

/** The account or Agent definition a new Session binds to, its title and labels. */
const sessionSelection = (
  parameters: SessionCreateParameters,
  executor: SessionExecutor | undefined,
): Pick<
  StoredSession,
  | "agentDefinitionRef"
  | "containment"
  | "executor"
  | "labels"
  | "permission"
  | "title"
  | "wakeOnChildSettle"
> => ({
  ...(parameters.definitionRef === undefined
    ? {}
    : { agentDefinitionRef: parameters.definitionRef }),
  ...(parameters.wakeOnChildSettle === true
    ? { wakeOnChildSettle: true as const }
    : {}),
  ...(executor === undefined ? {} : { executor }),
  ...(parameters.title === undefined ? {} : { title: parameters.title }),
  ...(parameters.labels === undefined ? {} : { labels: parameters.labels }),
  ...(parameters.hostAuthority === true
    ? { containment: "none" as const }
    : {}),
  ...(parameters.hostAuthority === true && parameters.permission !== undefined
    ? { permission: parameters.permission }
    : {}),
});

export const makeSession = ({
  executor,
  parameters,
  recordedAt,
  workspace,
  worktree,
}: {
  readonly executor?: SessionExecutor;
  readonly parameters: SessionCreateParameters;
  readonly recordedAt: string;
  readonly workspace: typeof workspaceSnapshotRowSchema.Type;
  readonly worktree?: CreateSessionWorktree;
}): StoredSession => ({
  ...sessionSchema.parse({
    createdAt: recordedAt,
    ...sessionSelection(parameters, executor),
    id: newSessionId(),
    projectId: workspace.projectId,
    revision: "1",
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: "idle",
    updatedAt: recordedAt,
    workspaceId: worktree?.workspaceId ?? parameters.workspaceId,
    workspaceRevision: workspace.revision.toString(),
    ...newWorktreeProjection(worktree),
  }),
  ...(executor === undefined
    ? { profile: "pi-rpc", runtime: EXECUTOR_IDS.pi }
    : { profile: "codex", runtime: "codex" }),
});

type CreatedSession = {
  readonly agent?: AgentRecord;
  readonly command: CreateSessionInput;
  readonly cwd?: string;
  readonly session: StoredSession;
};

/** What `session.created` records, including the Agent revision a Session started from. */
const createdEventPayload = ({
  agent,
  command,
  cwd,
  session,
}: CreatedSession) => ({
  ...(agent === undefined
    ? {}
    : { agentId: agent.id, agentRevision: agent.revision }),
  ...(session.agentDefinitionRef === undefined
    ? {}
    : { agentDefinitionRef: session.agentDefinitionRef }),
  ...(session.executor === undefined ? {} : { executor: session.executor }),
  ...createdHostPayload(session, command.parameters, {
    actorId: command.actorId,
    ...(cwd === undefined ? {} : { cwd }),
  }),
  projectId: session.projectId,
  ...sessionRuntimeProfile(session),
  workspaceId: session.workspaceId,
  workspaceRevision: session.workspaceRevision,
  ...createdWorktreePayload(session),
});

const makeSessionCreateCommand = (input: CreatedSession): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.session.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify(createdEventPayload(input)),
  eventType: "session.created",
  expectedRevision: 0n,
  method: "session.create",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(projectStoredSession(input.session)),
  targetId: input.session.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const requireUnchangedWorkspace = (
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

type SessionHostFields = Pick<
  SessionCreateParameters,
  "cwd" | "hostAuthority" | "permission"
>;

/** The values of the `sessions` insert, in column order. */
const sessionInsertValues = (
  session: StoredSession,
  host: SessionHostFields,
) => [
  session.id,
  session.workspaceId,
  BigInt(session.workspaceRevision),
  session.runtime,
  sessionRuntimeProfile(session).profile,
  session.state,
  BigInt(session.revision),
  session.title ?? "",
  session.createdAt,
  session.updatedAt,
  host.cwd ?? "",
  host.hostAuthority === true ? 1 : 0,
  host.permission ?? "",
  session.labels === undefined ? "" : JSON.stringify(session.labels),
  session.wakeOnChildSettle === true ? 1 : 0,
];

const insertSession = (
  database: DatabaseSync,
  session: StoredSession,
  host: SessionHostFields,
): void => {
  database
    .prepare(
      `INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, title, created_at, updated_at, start_directory,
        host_authority, permission_mode, labels_json, wake_on_child_settle
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?, NULLIF(?, ''), ?, NULLIF(?, ''), NULLIF(?, ''), ?)`,
    )
    .run(...sessionInsertValues(session, host));
  markSessionActivity(database, session.id, session.createdAt);
};

const decodePersistedSessionCreate = (
  commandId: string,
  result: PersistedCommandResult,
): SessionCreateResult => {
  try {
    return sessionCreateResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "session.create",
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(JSON.parse(result.resultJson)),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session creation result is invalid.",
    );
  }
};

/**
 * A child a Session's credential creates passes the spawn caps (D-338) and
 * its parent's Session guard (D-151) inside the create transaction, so the
 * lower limit wins; the caps name a refusal first when both trip. A child
 * that names no role takes its parent's while both depth limits admit a
 * child of its own, and is a worker at either limit (D-480).
 */
const admitChild = (
  database: DatabaseSync,
  parameters: SessionCreateParameters,
  parentSessionId: string,
): SessionLineage => {
  requireLiveParent(database, parentSessionId, parameters.workspaceId);
  const spawnDepth = requireSessionChildCaps(database, parentSessionId);
  const lineage = requireChildAdmission(database, {
    parentSessionId,
    role: parameters.role ?? readSessionLineage(database, parentSessionId).role,
    workspaceId: parameters.workspaceId,
    writes: createsWritingSession(parameters),
  });
  return parameters.role !== undefined ||
    (capsAdmitChildAt(database, spawnDepth) &&
      guardAdmitsChildOf(database, { ...lineage, parentSessionId }))
    ? lineage
    : { ...lineage, role: "worker" };
};

/** An operator's Session starts a lineage at depth 1. */
const admitLineage = (
  database: DatabaseSync,
  input: Pick<CreateSessionInput, "parameters" | "parentSessionId">,
): SessionLineage =>
  input.parentSessionId === undefined
    ? { depth: 1, role: input.parameters.role ?? "worker" }
    : admitChild(database, input.parameters, input.parentSessionId);

/**
 * The role a top-level create that names none takes (D-480): a person's
 * sandboxed Session is an orchestrator; a host-authority Session, a spawn, a
 * routine and every other actor's create stay workers, so a host-authority
 * parent still spawns children on other Nodes (D-346). The coordinator and a
 * bot's confirmed proposal name `worker` before they reach the Node's create.
 */
const impliedTopLevelRole = (
  input: Pick<CreateSessionInput, "actorId" | "delegation" | "parentSessionId">,
  parameters: SessionCreateParameters,
): SessionRole | undefined =>
  input.actorId === PERSON_ACTOR_ID &&
  input.delegation === undefined &&
  input.parentSessionId === undefined &&
  parameters.hostAuthority !== true
    ? "orchestrator"
    : undefined;

/**
 * Whether a create claims a manager slot (D-201): a top-level orchestrator
 * that names the role, or one that takes it by the Node's default and has an
 * `owner` label (D-480). The application checks it before it makes a
 * checkout; the create transaction decides.
 */
export const claimsManagerSlot = (
  input: Pick<
    CreateSessionInput,
    "actorId" | "delegation" | "parameters" | "parentSessionId"
  >,
): boolean => {
  const { parameters, parentSessionId } = input;
  if (parentSessionId !== undefined) return false;
  if (parameters.role !== undefined) return parameters.role === "orchestrator";
  return (
    impliedTopLevelRole(input, parameters) === "orchestrator" &&
    parameters.labels?.[MANAGER_OWNER_LABEL] !== undefined
  );
};

type Creation = {
  readonly input: CreateSessionInput;
  readonly parameters: SessionCreateParameters;
  readonly recordedAt: string;
};

/**
 * The create with the Node's defaults (D-480): the implied top-level role,
 * and parent wakes on for an orchestrator unless the caller turned them off.
 * It admits the lineage first, so a tripped guard names its limit before
 * account selection can fail. The request digest stays the caller's, so a
 * retry replays its receipt.
 */
const withCreateDefaults = (
  database: DatabaseSync,
  { input, parameters: requested, recordedAt }: Creation,
) => {
  const role = requested.role ?? impliedTopLevelRole(input, requested);
  const parameters = { ...requested, ...(role === undefined ? {} : { role }) };
  const lineage = admitLineage(database, { ...input, parameters });
  return {
    ...input,
    impliedRole: requested.role === undefined,
    parameters: {
      ...parameters,
      wakeOnChildSettle:
        parameters.wakeOnChildSettle ?? lineage.role === "orchestrator",
    },
    recordedAt,
  };
};

/** The deferred foreign key lets the binding admit the reserved runtime pair. */
const insertExecutorBindingIfAny = (
  database: DatabaseSync,
  session: StoredSession,
  recordedAt: string,
): void => {
  if (session.executor === undefined) return;
  insertSessionExecutorBinding(database, {
    executor: requireBindableConnection(database, {
      connectionId: session.executor.connectionId,
      ...(session.executor.effort === undefined
        ? {}
        : { effort: session.executor.effort }),
      executor: session.executor.kind,
      ...(session.executor.model === undefined
        ? {}
        : { model: session.executor.model }),
    }),
    recordedAt,
    sessionId: session.id,
  });
};

/**
 * A delegated child links to the parent its caller named, which may live on
 * another Node, at the depth the spawn caps admit it at. The caps count the
 * parent's children before this link exists, in the transaction that writes it.
 */
const insertSessionDelegation = (
  database: DatabaseSync,
  session: StoredSession,
  delegation: SessionDelegation | undefined,
): void => {
  if (delegation === undefined) return;
  const depth = requireSpawnCaps(database, delegation.claim);
  database
    .prepare(
      `INSERT INTO session_delegations(
        child_session_id, parent_session_id, bound_host_authority,
        bound_permission_mode, created_at, depth
      ) VALUES (?, ?, ?, NULLIF(?, ''), ?, ?)`,
    )
    .run(
      session.id,
      delegation.parentSessionId,
      delegation.boundHostAuthority ? 1 : 0,
      delegation.boundPermission ?? "",
      session.createdAt,
      depth,
    );
};

type PersistInput = Pick<
  CreateSessionInput,
  "actorId" | "delegation" | "parameters" | "parentSessionId"
> & {
  /** The Node chose the role: a top-level orchestrator without an owner label then holds no manager slot. */
  readonly impliedRole?: boolean;
  readonly recordedAt: string;
  readonly session: StoredSession;
  readonly worktree?: CreateSessionWorktree;
};

/**
 * Links a new Session to its parent, if any: its lineage, its delegation, and
 * the default trigger a parent that opted in to its children's wakes
 * holds on it (SUB-1), all in the create transaction.
 */
const linkSessionParent = (
  database: DatabaseSync,
  input: Pick<PersistInput, "delegation" | "recordedAt" | "session">,
  lineage: SessionLineage,
): void => {
  insertSessionLineage(database, input.session.id, lineage);
  insertSessionDelegation(database, input.session, input.delegation);
  ensureDefaultTrigger(database, {
    childSessionId: input.session.id,
    recordedAt: input.recordedAt,
  });
};

/** A child is work under its parent: a person's pause there admits that person alone (D-364). */
const requireChildUnderPause = (
  database: DatabaseSync,
  {
    actorId,
    delegation,
    parentSessionId,
  }: Pick<PersistInput, "actorId" | "delegation" | "parentSessionId">,
): void => {
  const parent = parentSessionId ?? delegation?.parentSessionId;
  if (parent !== undefined)
    requirePersonWhilePaused(database, { actorId, sessionId: parent });
};

/**
 * A top-level orchestrator claims its manager slot (D-201); one that took the
 * role by the Node's default holds a slot when it has an `owner` label (D-480).
 */
const requireManagerSlotIfClaimed = (
  database: DatabaseSync,
  { impliedRole, session }: Pick<PersistInput, "impliedRole" | "session">,
  lineage: SessionLineage,
): void => {
  if (
    impliedRole === true &&
    session.labels?.[MANAGER_OWNER_LABEL] === undefined
  )
    return;
  requireManagerSlot(database, {
    labels: session.labels,
    lineage,
    projectId: session.projectId,
  });
};

export const persistSessionAndMailbox = (
  database: DatabaseSync,
  input: PersistInput,
): void => {
  const { parameters, recordedAt, session, worktree } = input;
  requireChildUnderPause(database, input);
  requireUnchangedWorkspace(database, session);
  requireSessionAdmission(database, session);
  const lineage = admitLineage(database, input);
  requireManagerSlotIfClaimed(database, input, lineage);
  insertExecutorBindingIfAny(database, session, recordedAt);
  insertSession(database, session, parameters);
  linkSessionParent(database, input, lineage);
  if (worktree !== undefined)
    insertSessionWorktree(database, {
      recordedAt,
      sessionId: session.id,
      worktree,
    });
  createSessionMailbox(database, {
    recordedAt,
    sessionId: session.id,
    workspaceId: session.workspaceId,
  });
};

const requireDefinitionSnapshot = (
  input: Pick<CreateSessionInput, "definitionSnapshot">,
  parameters: Pick<SessionCreateParameters, "definitionRef">,
) => {
  const snapshot =
    input.definitionSnapshot === undefined
      ? undefined
      : agentDefinitionSnapshotSchema.parse(input.definitionSnapshot);
  if (
    (snapshot === undefined) !== (parameters.definitionRef === undefined) ||
    (snapshot !== undefined &&
      (snapshot.reference.key !== parameters.definitionRef?.key ||
        snapshot.reference.version !== parameters.definitionRef?.version ||
        snapshot.reference.contentDigest !==
          parameters.definitionRef?.contentDigest))
  ) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "A Node-verified Agent definition snapshot is required.",
    );
  }
  return snapshot;
};

const persistSessionDefinition = (
  database: DatabaseSync,
  sessionId: string,
  snapshot: AgentDefinitionSnapshot | undefined,
): void => {
  if (snapshot === undefined) return;
  database
    .prepare(
      "INSERT INTO session_agent_definitions(session_id, snapshot_json) VALUES (?, ?)",
    )
    .run(sessionId, JSON.stringify(snapshot));
};

/** The named account, bound with the executor, model and effort the request gives. */
const namedExecutor = (
  database: DatabaseSync,
  parameters: SessionCreateParameters,
  connectionId: string,
): SessionExecutor =>
  requireBindableConnection(database, {
    connectionId,
    ...(parameters.effort === undefined ? {} : { effort: parameters.effort }),
    ...(parameters.executor === undefined
      ? {}
      : { executor: parameters.executor }),
    ...(parameters.model === undefined ? {} : { model: parameters.model }),
  });

/** A named account (a gateway with its executor), or the account the Node picks for an executor kind; either with the model the request names. */
const executorFor = (
  database: DatabaseSync,
  parameters: SessionCreateParameters,
  selection: {
    readonly projectId: string;
    readonly recordedAt: string;
    readonly systemDefault?: boolean;
  },
): { readonly executor?: SessionExecutor } => {
  if (parameters.connectionId !== undefined)
    return {
      executor: namedExecutor(database, parameters, parameters.connectionId),
    };
  return parameters.executor === undefined
    ? {}
    : {
        executor: withEffort(
          {
            ...selectExecutorConnection(database, {
              kind: parameters.executor,
              ...selection,
            }),
            ...(parameters.model === undefined
              ? {}
              : { model: parameters.model }),
          },
          parameters.effort,
        ),
      };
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

/** The Agent a request names, when its Project is the Workspace's. */
const agentFor = (
  database: DatabaseSync,
  input: {
    readonly checkedAgentRevision?: string;
    readonly parameters: SessionCreateParameters;
    readonly projectId: string;
  },
): { readonly agent?: AgentRecord } => {
  const { checkedAgentRevision, parameters, projectId } = input;
  return parameters.agentId === undefined
    ? {}
    : {
        agent: requireSessionAgent(database, {
          agentId: parameters.agentId,
          projectId,
          ...(checkedAgentRevision === undefined
            ? {}
            : { checkedRevision: checkedAgentRevision }),
        }),
      };
};

/** The Workspace the Session joins: the worktree Workspace of a coding Session. */
const workspaceFor = (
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

/** The executor a new Session binds to; a host-authority one needs a system-default account. */
const chosenExecutor = (
  database: DatabaseSync,
  input: {
    readonly agent?: AgentRecord;
    readonly parameters: SessionCreateParameters;
    readonly projectId: string;
    readonly recordedAt: string;
  },
): { readonly executor?: SessionExecutor } => {
  const { agent, parameters, projectId, recordedAt } = input;
  const chosen =
    agent === undefined
      ? executorFor(database, parameters, {
          projectId,
          recordedAt,
          ...(parameters.hostAuthority === true ? { systemDefault: true } : {}),
        })
      : { executor: agentExecutor(database, agent, recordedAt) };
  if (parameters.hostAuthority === true)
    requireHostAccount(database, chosen.executor);
  return chosen;
};

/**
 * A top-level orchestrator without a name takes `<project> · <owner>`
 * ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)); a caller's title wins.
 */
const projectNameOf = (
  database: DatabaseSync,
  projectId: string,
): string | undefined => {
  const row = database
    .prepare("SELECT name FROM projects WHERE project_id = ?")
    .get(projectId);
  return typeof row?.name === "string" ? row.name : undefined;
};

export const withManagerTitle = (
  database: DatabaseSync,
  input: Pick<CreateSessionInput, "parameters" | "parentSessionId">,
  projectId: string,
): SessionCreateParameters => {
  const { parameters, parentSessionId } = input;
  const owner = parameters.labels?.[MANAGER_OWNER_LABEL];
  if (
    parameters.title !== undefined ||
    parameters.role !== "orchestrator" ||
    parentSessionId !== undefined ||
    owner === undefined
  )
    return parameters;
  const name = projectNameOf(database, projectId);
  return name === undefined
    ? parameters
    : { ...parameters, title: managerSessionTitle(name, owner) };
};

const decodeSourceTitle = Schema.decodeUnknownSync(
  Schema.UndefinedOr(Schema.Struct({ title: Schema.NullOr(Schema.String) })),
);

/**
 * A fork or switch successor without a title takes its source's at its
 * creation: a switch keeps it, a fork marks it "(fork)". The create digest
 * leaves the title out, so a rename of the source before a retry changes no
 * create.
 */
const withSuccessorTitle = (
  database: DatabaseSync,
  parameters: SessionCreateParameters,
): SessionCreateParameters => {
  const source = parameters.labels?.["fork-of"];
  if (parameters.title !== undefined || source === undefined) return parameters;
  const title = decodeSourceTitle(
    database
      .prepare("SELECT title FROM sessions WHERE session_id = ?")
      .get(source),
  )?.title;
  if (title === undefined || title === null) return parameters;
  return {
    ...parameters,
    title:
      parameters.labels?.["fork-turn"] === undefined
        ? title
        : forkSessionTitle(title),
  };
};

/** The title rules a create applies: a manager's, then a successor's. */
const titled = (
  database: DatabaseSync,
  input: Pick<CreateSessionInput, "parameters" | "parentSessionId">,
  projectId: string,
): SessionCreateParameters =>
  withSuccessorTitle(database, withManagerTitle(database, input, projectId));

type PrepareInput = Pick<
  CreateSessionInput,
  "delegation" | "parameters" | "parentSessionId"
> & {
  readonly checkedAgentRevision?: string;
  readonly recordedAt: string;
  readonly worktree?: CreateSessionWorktree;
};

const prepareSession = (
  database: DatabaseSync,
  input: PrepareInput,
): { readonly agent?: AgentRecord; readonly session: StoredSession } => {
  const { delegation, recordedAt, worktree } = input;
  const parentSessionId = input.parentSessionId ?? delegation?.parentSessionId;
  const workspace = workspaceFor(database, input);
  const { projectId } = workspace;
  const parameters = titled(database, input, projectId);
  const { agent } = agentFor(database, { ...input, projectId });
  const chosen = chosenExecutor(database, {
    ...(agent === undefined ? {} : { agent }),
    parameters,
    projectId,
    recordedAt,
  });
  return {
    ...(agent === undefined ? {} : { agent }),
    session: {
      ...makeSession({
        ...chosen,
        parameters,
        recordedAt,
        workspace,
        ...(worktree === undefined ? {} : { worktree }),
      }),
      ...(parentSessionId === undefined ? {} : { parentSessionId }),
    },
  };
};

/**
 * The goal a create names, set with the Session in its transaction by the
 * creator: a parent for its child, else the person. The goal keeps its own
 * receipt, so `goal.show` and `goal.update` treat it as any set.
 */
const setFirstGoal = (
  database: DatabaseSync,
  { input, parameters, recordedAt }: Creation,
  sessionId: string,
): void => {
  if (parameters.goal === undefined) return;
  setGoalInCreate(
    {
      ...(input.parentSessionId === undefined
        ? {}
        : { actingSessionId: input.parentSessionId }),
      actorId: input.actorId,
      database,
      now: recordedAt,
    },
    {
      commandId: createGoalCommandId(parameters.commandId),
      ...(parameters.goal.dod === undefined
        ? {}
        : { dod: parameters.goal.dod }),
      sessionId,
      text: parameters.goal.text,
    },
  );
};

const commitSessionCreation = (
  database: DatabaseSync,
  creation: Creation,
): PersistedCommandResult => {
  const { input, recordedAt } = creation;
  const snapshot = requireDefinitionSnapshot(input, creation.parameters);
  const creating = withCreateDefaults(database, creation);
  const { parameters } = creating;
  const prepared = prepareSession(database, creating);
  const { agent, session } = prepared;
  const cwd = hostLaunchDirectory(database, session, parameters);
  return commitCommandWithMutation({
    database,
    input: makeSessionCreateCommand({
      ...(agent === undefined ? {} : { agent }),
      command: input,
      ...(cwd === undefined ? {} : { cwd }),
      session,
    }),
    mutate: () => {
      persistSessionAndMailbox(database, { ...creating, session });
      persistSessionDefinition(database, session.id, snapshot);
      if (agent !== undefined) insertSessionAgent(database, session.id, agent);
      persistToolSelection(database, { ...creating, ...prepared });
      setFirstGoal(database, creation, session.id);
    },
    recordedAt,
  });
};

export const createSession = (
  database: DatabaseSync,
  input: CreateSessionInput,
  recordedAt: string,
): SessionCreateResult => {
  const parameters = sessionCreateParametersSchema.parse(input.parameters);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "session.create",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return decodePersistedSessionCreate(parameters.commandId, existing);
  }
  return decodePersistedSessionCreate(
    parameters.commandId,
    commitSessionCreation(database, { input, parameters, recordedAt }),
  );
};

export const sessionCreateResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionCreateResult => decodePersistedSessionCreate(commandId, result);
