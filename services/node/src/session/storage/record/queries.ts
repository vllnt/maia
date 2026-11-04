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
  lastTurnFailedSql,
  openQuestionSql,
  pendingApprovalSql,
  settledUnreviewedSql,
} from "./attention-sql.js";
import {
  decodeSessionRow,
  noteSessionFailures,
  observedFields,
  readSessionRow,
  sessionFromRow,
  sessionSelect,
  statementWithBigInts,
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

/** Failed, waiting for approval, an open question, a failed last turn, a stall or an unreviewed settlement. */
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
    OR ${lastTurnFailedSql("sessions.session_id")}
    OR ${settledUnreviewedSql("sessions.session_id")})`,
    values: [
      JSON.stringify(context.stalledSessionIds),
      context.now,
      context.now,
      context.now,
    ],
  };
};

/** One clause per label: a Session matches when it carries every label with its given value. */
const labelClauses = (
  labels: SessionListParameters["labels"],
): readonly Clause[] =>
  Object.entries(labels ?? {}).map(([key, value]) => ({
    sql: `EXISTS (SELECT 1 FROM json_each(sessions.labels_json)
      WHERE json_each.key = ? AND json_each.value = ?)`,
    values: [key, value],
  }));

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
  ...labelClauses(parameters.labels),
  ...(parameters.attention === true ? [attentionClause(context)] : []),
];

/** One page in creation order, of a Project or of the whole Node. */
export const listSessions = (
  database: DatabaseSync,
  rawParameters: SessionListParameters,
  attention?: SessionListAttentionContext,
): SessionListResult => {
  const parameters = sessionListParametersSchema.parse(rawParameters);
  const limit = parameters.limit ?? DEFAULT_SESSION_LIST_PAGE_SIZE;
  const clauses = listClauses(parameters, attention);
  const rows = statementWithBigInts(
    database,
    `${sessionSelect}
     WHERE ${clauses.map((clause) => clause.sql).join(" AND ")}
     ORDER BY sessions.sequence LIMIT ?`,
  )
    .all(...clauses.flatMap((clause) => clause.values), limit + 1)
    .map(decodeSessionRow);
  const visible = rows.slice(0, limit);
  const noteFailures = noteSessionFailures(database);
  const last = visible.at(-1);
  return sessionListResultSchema.parse({
    items: visible.map((row) => ({
      ...projectStoredSession(sessionFromRow(row, noteFailures)),
      ...observedFields(row, true),
    })),
    method: "session.list",
    ...(rows.length > limit && last !== undefined
      ? { nextCursor: last.sequence.toString() }
      : {}),
  });
};

export const showSession = (
  database: DatabaseSync,
  sessionId: string,
): SessionShowResult => {
  const row = readSessionRow(database, sessionId);
  return sessionShowResultSchema.parse({
    method: "session.show",
    session: {
      ...projectStoredSession(
        sessionFromRow(row, noteSessionFailures(database)),
      ),
      ...observedFields(row),
    },
  });
};
