import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import {
  DEFAULT_SESSION_LIST_PAGE_SIZE,
  type SessionListParameters,
  sessionListParametersSchema,
  type SessionListResult,
  sessionListResultSchema,
  type SessionShowResult,
  sessionShowResultSchema,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { projectStoredSession } from "../projection/index.js";

import {
  openQuestionSql,
  pendingApprovalSql,
  settledUnreviewedSql,
} from "./attention-sql.js";
import {
  decodeSessionRow,
  readSession,
  sessionFromRow,
  sessionSelect,
  statementWithBigInts,
  type UnreadableFailureSink,
} from "./record.js";

/** What an attention filter needs beyond the database: the clock and live stalls. */
export type SessionListAttentionContext = {
  readonly now: string;
  /** Sessions whose live runtime reports a stalled turn. */
  readonly stalledSessionIds: readonly string[];
};

type Clause = {
  readonly sql: string;
  readonly values: readonly SQLInputValue[];
};

/** Failed, waiting for approval, an open question, a stall or an unreviewed settlement. */
const attentionClause = (
  context: SessionListAttentionContext | undefined,
): Clause => {
  if (context === undefined)
    throw makeNodeRuntimeError(
      "internal_error",
      "The attention filter needs the clock and live runtimes.",
    );
  return {
    sql: `(sessions.state IN ('failed', 'waiting-approval')
    OR sessions.session_id IN (SELECT value FROM json_each(?))
    OR ${openQuestionSql("sessions.session_id")}
    OR ${pendingApprovalSql("sessions.session_id")}
    OR ${settledUnreviewedSql("sessions.session_id")})`,
    values: [
      JSON.stringify(context.stalledSessionIds),
      context.now,
      context.now,
      context.now,
    ],
  };
};

const listClauses = (
  parameters: SessionListParameters,
  context: SessionListAttentionContext | undefined,
): readonly Clause[] => [
  {
    sql: "sessions.sequence > ?",
    values: [BigInt(parameters.afterCursor ?? "0")],
  },
  ...(parameters.projectId === undefined
    ? []
    : [{ sql: "workspaces.project_id = ?", values: [parameters.projectId] }]),
  ...(parameters.states === undefined
    ? []
    : [
        {
          sql: "sessions.state IN (SELECT value FROM json_each(?))",
          values: [JSON.stringify(parameters.states)],
        },
      ]),
  ...(parameters.attention === true ? [attentionClause(context)] : []),
];

type SessionListOptions = {
  readonly attention?: SessionListAttentionContext;
  readonly onUnreadable?: UnreadableFailureSink;
};

/** One page in creation order, of a Project or of the whole Node. */
export const listSessions = (
  database: DatabaseSync,
  rawParameters: SessionListParameters,
  options: SessionListOptions = {},
): SessionListResult => {
  const parameters = sessionListParametersSchema.parse(rawParameters);
  const limit = parameters.limit ?? DEFAULT_SESSION_LIST_PAGE_SIZE;
  const clauses = listClauses(parameters, options.attention);
  const rows = statementWithBigInts(
    database,
    `${sessionSelect}
     WHERE ${clauses.map((clause) => clause.sql).join(" AND ")}
     ORDER BY sessions.sequence LIMIT ?`,
  )
    .all(...clauses.flatMap((clause) => clause.values), limit + 1)
    .map(decodeSessionRow);
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return sessionListResultSchema.parse({
    items: visible.map((row) =>
      projectStoredSession(sessionFromRow(row, options.onUnreadable)),
    ),
    method: "session.list",
    ...(rows.length > limit && last !== undefined
      ? { nextCursor: last.sequence.toString() }
      : {}),
  });
};

export const showSession = (
  database: DatabaseSync,
  sessionId: string,
  onUnreadable?: UnreadableFailureSink,
): SessionShowResult =>
  sessionShowResultSchema.parse({
    method: "session.show",
    session: projectStoredSession(
      readSession(database, sessionId, onUnreadable),
    ),
  });
