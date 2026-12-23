import type { DatabaseSync } from "node:sqlite";

import {
  type GoalListParameters,
  type GoalListResult,
  MAX_GOAL_LIST,
  type SessionRole,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { CHILD_SESSIONS_SQL } from "../records/index.js";
import {
  budgetOf,
  decodeGoalDod,
  decodeGoalRow,
  GOAL_COLUMNS,
  goalPreviewOf,
} from "../records/index.js";

/**
 * Who lists: a person reads every goal of the Project; a Session reads its
 * own goal and, as an orchestrator, its children's. The Node sets it from
 * the credential, never from the request.
 */
export type GoalListReader =
  | { readonly kind: "person" }
  | {
      readonly kind: "session";
      readonly role: SessionRole;
      readonly sessionId: string;
    };

/** The Sessions whose goals a Session reader reaches: itself and, for an orchestrator, its direct children. */
const readerSessions = (
  database: DatabaseSync,
  reader: Extract<GoalListReader, { readonly kind: "session" }>,
): readonly string[] =>
  reader.role === "orchestrator"
    ? [
        reader.sessionId,
        ...database
          .prepare(CHILD_SESSIONS_SQL)
          .all(reader.sessionId)
          .flatMap(({ child }) => (typeof child === "string" ? [child] : [])),
      ]
    : [reader.sessionId];

const requireProject = (database: DatabaseSync, projectId: string): void => {
  if (
    database
      .prepare("SELECT 1 AS found FROM projects WHERE project_id = ?")
      .get(projectId) === undefined
  )
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Project was not found.",
    );
};

const PROJECT_SESSIONS = `SELECT sessions.session_id FROM sessions
  JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
  WHERE workspaces.project_id = ?`;

/** One listed goal: the start of its text and its definition-of-done lines, done and in all. */
const itemOf = (stored: unknown): GoalListResult["items"][number] => {
  const row = decodeGoalRow(stored);
  const dod = decodeGoalDod(row.dodJson);
  return {
    budget: budgetOf(row),
    dod: {
      done: dod.filter(({ done }) => done !== null).length,
      total: dod.length,
    },
    revision: String(row.revision),
    sessionId: row.sessionId,
    setAt: row.setAt ?? "",
    state: row.state,
    text: goalPreviewOf(row.text ?? ""),
    version: row.version,
  };
};

/** The Sessions a Session reader reaches, as SQL; a person reaches every Session of the Project. */
const reachSqlOf = (reach: readonly string[] | undefined): string =>
  reach === undefined
    ? ""
    : ` AND session_id IN (${reach.map(() => "?").join(", ")})`;

/**
 * The goals of one Project's Sessions the reader may read, the newest set
 * first. A cleared goal lists nothing. A Session reader never names
 * the Sessions it reads: the Node takes them from its credential.
 */
export const listGoals = (
  database: DatabaseSync,
  reader: GoalListReader,
  parameters: GoalListParameters,
): GoalListResult => {
  requireProject(database, parameters.projectId);
  const reach =
    reader.kind === "person" ? undefined : readerSessions(database, reader);
  const rows = database
    .prepare(
      `SELECT ${GOAL_COLUMNS} FROM session_goals
       WHERE text IS NOT NULL AND digest IS NOT NULL AND set_at IS NOT NULL
         AND session_id IN (${PROJECT_SESSIONS})${reachSqlOf(reach)}${parameters.state === undefined ? "" : " AND state = ?"}
       ORDER BY set_at DESC, session_id LIMIT ?`,
    )
    .all(
      parameters.projectId,
      ...(reach ?? []),
      ...(parameters.state === undefined ? [] : [parameters.state]),
      parameters.limit ?? MAX_GOAL_LIST,
    );
  return {
    items: rows.map(itemOf),
    method: "goal.list",
    projectId: parameters.projectId,
  };
};
