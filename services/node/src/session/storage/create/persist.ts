import type { SessionCreateParameters } from "@maiaos/protocol";
import {
  type AgentDefinitionSnapshot,
  agentDefinitionSnapshotSchema,
} from "@maiaos/protocol/agent-definition";

import { requirePersonWhilePaused } from "../../../goal/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  insertSessionLineage,
  MANAGER_OWNER_LABEL,
  requireManagerSlot,
  type SessionLineage,
} from "../../../session-guard/index.js";
import { markSessionActivity } from "../../activity/index.js";
import { ensureDefaultTrigger } from "../../parent-wake/storage/index.js";
import { requireSpawnCaps } from "../../spawn-caps/index.js";
import {
  insertSessionExecutorBinding,
  requireBindableConnection,
} from "../executor/index.js";
import { createSessionMailbox } from "../mailbox/index.js";
import type { StoredSession } from "../projection/index.js";
import {
  requireSessionAdmission,
  sessionRuntimeProfile,
} from "../record/index.js";
import { insertSessionWorktree } from "../worktree/index.js";

import { admitLineage } from "./admission.js";
import {
  type CreateDatabase,
  type CreateSessionInput,
  type CreateSessionWorktree,
  requireUnchangedWorkspace,
  type SessionDelegation,
} from "./request.js";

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
  database: CreateDatabase,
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

/** The deferred foreign key lets the binding admit the reserved runtime pair. */
const insertExecutorBindingIfAny = (
  database: CreateDatabase,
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
  database: CreateDatabase,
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
  database: CreateDatabase,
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
  database: CreateDatabase,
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
  database: CreateDatabase,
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
  database: CreateDatabase,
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

export const requireDefinitionSnapshot = (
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

export const persistSessionDefinition = (
  database: CreateDatabase,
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
