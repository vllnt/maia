import type { DatabaseSync } from "node:sqlite";

import { HOLD_ADMISSION_ERROR_CODE } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

/** The exact Project and account (Connection) a new piece of work would use. */
export type HoldSubject = {
  readonly connectionId?: string;
  readonly projectId?: string;
};

export type ActiveHoldMatch = {
  readonly holdId: string;
  readonly kind: "connection" | "project";
  readonly targetId: string;
};

const matchSchema = Schema.Struct({
  holdId: Schema.String,
  kind: Schema.Literals(["connection", "project"]),
  targetId: Schema.String,
});
const decodeMatch = Schema.decodeUnknownSync(matchSchema);

/**
 * The oldest active hold on the subject's Project or account. Target IDs are
 * never empty, so an absent Project or account matches no row.
 */
export const findActiveHold = (
  database: DatabaseSync,
  subject: HoldSubject,
): ActiveHoldMatch | undefined => {
  const row = database
    .prepare(
      `SELECT holds.hold_id AS holdId, hold_targets.target_kind AS kind,
         hold_targets.target_id AS targetId
       FROM hold_targets JOIN holds ON holds.hold_id = hold_targets.hold_id
       WHERE holds.state = 'active' AND (
         (hold_targets.target_kind = 'project' AND hold_targets.target_id = ?)
         OR (hold_targets.target_kind = 'connection' AND hold_targets.target_id = ?)
       )
       ORDER BY holds.sequence, hold_targets.position LIMIT 1`,
    )
    .get(subject.projectId ?? "", subject.connectionId ?? "");
  return row === undefined ? undefined : decodeMatch(row);
};

/** The typed rejection names the hold and the exact target it holds. */
export const heldError = (match: ActiveHoldMatch): NodeRuntimeError =>
  makeNodeRuntimeError(
    HOLD_ADMISSION_ERROR_CODE,
    `${match.kind === "project" ? "Project" : "Account"} ${match.targetId} is held by ${match.holdId}; release the hold to admit new work.`,
  );

/** Match an archived Project by a Session column or bound SQL parameter. */
export const archivedProjectForSessionSql = (
  sessionIdSql: string,
): string => `EXISTS (
  SELECT 1 FROM sessions s
  JOIN workspaces w ON w.workspace_id = s.workspace_id
  JOIN projects p ON p.project_id = w.project_id
  WHERE s.session_id = ${sessionIdSql} AND p.archived_at IS NOT NULL
)`;

/** An archived Project takes no new work until a person restores it. */
export const requireActiveProject = (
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
      "The Project is archived. Restore it (maia project restore) before it takes new work.",
    );
};

/**
 * Rejects new work on an archived Project or a held Project or account.
 * Callers run it inside the transaction that admits the work.
 */
export const requireAdmission = (
  database: DatabaseSync,
  subject: HoldSubject,
): void => {
  if (subject.projectId !== undefined)
    requireActiveProject(database, subject.projectId);
  const match = findActiveHold(database, subject);
  if (match !== undefined) throw heldError(match);
};
