import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

/**
 * The Project's own active grants and those of its Workspace (the container
 * that holds it). A Project outside any container matches no Workspace grant.
 */
const grantedToProject = `connection_grants.state = 'active' AND (
  (connection_grants.scope_kind = 'project' AND connection_grants.scope_id = :projectId)
  OR (connection_grants.scope_kind = 'workspace' AND connection_grants.scope_id =
    (SELECT container_id FROM projects WHERE project_id = :projectId))
)`;

const connectionIdRowSchema = Schema.Struct({ connectionId: Schema.String });
const decodeConnectionId = Schema.decodeUnknownSync(connectionIdRowSchema);

type GrantSubject = {
  readonly connectionId?: string;
  readonly projectId: string;
};

/**
 * Why no grant offers the account to the Project, or `undefined` when one does.
 * Work without an account (a Pi Session) has nothing to check. Callers run it
 * inside the transaction that moves the work, so a committed revoke is never
 * missed.
 */
export const findGrantRefusal = (
  database: DatabaseSync,
  subject: GrantSubject,
): NodeRuntimeError | undefined => {
  if (subject.connectionId === undefined) return undefined;
  const granted = database
    .prepare(
      `SELECT 1 FROM connection_grants
       WHERE connection_id = :connectionId AND ${grantedToProject} LIMIT 1`,
    )
    .get({ connectionId: subject.connectionId, projectId: subject.projectId });
  return granted === undefined
    ? makeNodeRuntimeError(
        "configuration_invalid",
        `Account ${subject.connectionId} is not granted to Project ${subject.projectId} or its Workspace: run 'maia connection grant set ${subject.connectionId} --project ${subject.projectId}', or use --container <container-id> to grant the whole Workspace.`,
      )
    : undefined;
};

/** Rejects new work on an account no grant offers the Project. */
export const requireConnectionGrant = (
  database: DatabaseSync,
  subject: GrantSubject,
): void => {
  const refusal = findGrantRefusal(database, subject);
  if (refusal !== undefined) throw refusal;
};

/** The accounts granted to the Project or its Workspace. */
export const grantedConnectionIds = (
  database: DatabaseSync,
  projectId: string,
): ReadonlySet<string> =>
  new Set(
    database
      .prepare(
        `SELECT DISTINCT connection_id AS connectionId FROM connection_grants
         WHERE ${grantedToProject}`,
      )
      .all({ projectId })
      .map((row) => decodeConnectionId(row).connectionId),
  );

/** The accounts a Session of the Project may use. */
export type ConnectionChoice = {
  readonly connectionIds: ReadonlySet<string>;
};

const poolRowSchema = Schema.Struct({ poolId: Schema.String });
const decodePoolRow = Schema.decodeUnknownSync(poolRowSchema);

/**
 * The accounts automatic selection chooses among. The Project's pool outranks
 * its Workspace's, and an `off` pool defers to the next scope. With no pool
 * every granted account is eligible. A pool narrows grants and never widens
 * them: a member without an active grant drops out.
 */
export const resolveConnectionChoice = (
  database: DatabaseSync,
  projectId: string,
): ConnectionChoice => {
  const granted = grantedConnectionIds(database, projectId);
  const row = database
    .prepare(
      `SELECT pool_id AS poolId FROM connection_pools
       WHERE mode <> 'off' AND (
         (scope_kind = 'project' AND scope_id = :projectId)
         OR (scope_kind = 'workspace' AND scope_id =
           (SELECT container_id FROM projects WHERE project_id = :projectId)))
       ORDER BY scope_kind = 'workspace' LIMIT 1`,
    )
    .get({ projectId });
  if (row === undefined) return { connectionIds: granted };
  const pool = decodePoolRow(row);
  const members = database
    .prepare(
      "SELECT connection_id AS connectionId FROM connection_pool_members WHERE pool_id = ?",
    )
    .all(pool.poolId)
    .map((member) => decodeConnectionId(member).connectionId)
    .filter((connectionId) => granted.has(connectionId));
  return { connectionIds: new Set(members) };
};
