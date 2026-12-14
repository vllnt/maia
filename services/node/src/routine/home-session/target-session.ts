import type { RoutineTemplate } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { StoreConnection } from "../../storage/transaction/index.js";

/** The Session with its Project; each check adds its condition, and takes the Session and the Project. */
const TARGET_SQL = `SELECT 1 FROM sessions
  JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
  WHERE sessions.session_id = ?`;
const IN_PROJECT = " AND workspaces.project_id = ?";
const LIVE = `${IN_PROJECT} AND sessions.archived_at IS NULL`;

export const hostAuthorityTargetProblem =
  "has host authority, which routines cannot use";

/** Each check a target passes, in order, with the reason a Session that fails it gives. */
const TARGET_CHECKS = [
  [`${TARGET_SQL} AND ? IS NOT NULL`, "does not exist"],
  [`${TARGET_SQL}${IN_PROJECT}`, "belongs to another Project"],
  [`${TARGET_SQL}${LIVE}`, "is archived"],
  [`${TARGET_SQL}${LIVE} AND sessions.state <> 'failed'`, "failed"],
  [
    `${TARGET_SQL}${LIVE} AND sessions.host_authority = 0`,
    hostAuthorityTargetProblem,
  ],
] as const;

/** Why a routine cannot send to the Session it targets: missing, of another Project, or ended. */
const targetProblem = (
  database: Pick<StoreConnection, "prepare">,
  sessionId: string,
  projectId: string,
): string | undefined =>
  TARGET_CHECKS.find(
    ([sql]) => database.prepare(sql).get(sessionId, projectId) === undefined,
  )?.[1];

/**
 * The Session a routine that targets one sends to, or why it cannot: the exact
 * Session the template names, of the routine's own Project, neither archived
 * nor failed. A missing Session is never replaced by another.
 */
export const targetSessionOf = (
  database: Pick<StoreConnection, "prepare">,
  template: RoutineTemplate,
): { readonly problem?: string; readonly sessionId?: string } => {
  const { projectId, sessionId } = template;
  if (sessionId === undefined) return {};
  const problem = targetProblem(database, sessionId, projectId);
  return problem === undefined ? { sessionId } : { problem };
};

/** A routine that targets a Session needs that exact Session live in its Project: otherwise the create or update fails closed. */
export const requireTargetSession = (
  database: Pick<StoreConnection, "prepare">,
  template: RoutineTemplate,
): void => {
  const { problem } = targetSessionOf(database, template);
  if (problem !== undefined && template.sessionId !== undefined)
    throw makeNodeRuntimeError(
      "home_session_unavailable",
      `Session ${template.sessionId} ${problem}; a routine sends only to a live Session of its own Project.`,
    );
};
