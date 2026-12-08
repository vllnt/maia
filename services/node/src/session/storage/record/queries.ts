import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import {
  DEFAULT_SESSION_LIST_PAGE_SIZE,
  DEFAULT_SESSION_SETTLED_IDLE_SECONDS,
  type Session,
  SESSION_SKILL_SKIP_REASONS,
  type SessionListParameters,
  sessionListParametersSchema,
  type SessionListResult,
  sessionListResultSchema,
  type SessionShowResult,
  sessionShowResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { ATTEMPT_FILTER } from "../../activity/index.js";
import { childOfSql } from "../parent-link/index.js";
import { projectStoredSession } from "../projection/index.js";
import { readSessionTriage, sessionSnoozedSql } from "../triage/index.js";

import {
  lastTurnFailedSql,
  openQuestionSql,
  pendingApprovalSql,
  settledUnreviewedSql,
  usageLimitSnoozedSql,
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
  /**
   * The person who reads the list: each Session carries their unread mark
   * and snooze, and their snoozed Sessions leave the list unless it asks for them.
   */
  readonly reader?: string;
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
    sql: `NOT ${usageLimitSnoozedSql("sessions.session_id")}
    AND (sessions.state IN ('failed', 'waiting-approval')
    OR sessions.session_id IN (SELECT value FROM json_each(?))
    OR ${openQuestionSql("sessions.session_id")}
    OR ${pendingApprovalSql("sessions.session_id")}
    OR ${lastTurnFailedSql("sessions.session_id")}
    OR ${settledUnreviewedSql("sessions.session_id")})`,
    values: [
      context.now,
      JSON.stringify(context.stalledSessionIds),
      context.now,
      context.now,
      context.now,
    ],
  };
};

/**
 * Not archived, and stopped, failed, finished, or idle for `idleForSeconds`
 * (one day by default). A finished Session sits idle after a completed latest
 * attempt, the same attempt its `done` status follows, and settles at once. An idle Session is idle since its newest turn changed, or since
 * its record last changed when it has no turn, so a rename never postpones
 * retirement. Needs the clock.
 */
const settledClause = (
  parameters: SessionListParameters,
  context: SessionListAttentionContext | undefined,
): Clause => {
  if (context === undefined)
    throw makeNodeRuntimeError(
      "internal_error",
      "The settled filter needs the clock.",
    );
  const idleFor =
    (parameters.idleForSeconds ?? DEFAULT_SESSION_SETTLED_IDLE_SECONDS) * 1000;
  return {
    sql: `(sessions.archived_at IS NULL AND (
      sessions.state IN ('stopped', 'failed')
      OR (sessions.activity = 'idle' AND (
        (SELECT t.state FROM session_turns t
          WHERE t.session_id = sessions.session_id AND ${ATTEMPT_FILTER}
          ORDER BY t.sequence DESC LIMIT 1) = 'completed'
        OR COALESCE((SELECT MAX(t.updated_at) FROM session_turns t
          WHERE t.session_id = sessions.session_id), sessions.updated_at) <= ?
      ))))`,
    values: [new Date(Date.parse(context.now) - idleFor).toISOString()],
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

/** The direct children of the named Session, through either link; ANDed with the other clauses, so never wider than they allow. */
const parentClauses = (
  parentSessionId: string | undefined,
): readonly Clause[] =>
  parentSessionId === undefined
    ? []
    : [
        {
          sql: childOfSql,
          values: [parentSessionId, parentSessionId, parentSessionId],
        },
      ];

/**
 * The reader's snoozed Sessions alone, the rest (`exclude`), or by
 * default every Session, so a drain or a count never misses a running one.
 * A reader with no person, such as an agent, has snoozed nothing.
 */
const snoozeClauses = (
  { snoozed }: SessionListParameters,
  context: SessionListAttentionContext | undefined,
): readonly Clause[] => {
  if (snoozed === undefined) return [];
  if (context?.reader === undefined)
    return snoozed === "only" ? [{ sql: "0", values: [] }] : [];
  return [
    {
      sql: `${snoozed === "only" ? "" : "NOT "}${sessionSnoozedSql("sessions.session_id")}`,
      values: [context.reader, context.now],
    },
  ];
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
  ...labelClauses(parameters.labels),
  ...parentClauses(parameters.parentSessionId),
  ...(parameters.attention === true ? [attentionClause(context)] : []),
  ...(parameters.settled === true ? [settledClause(parameters, context)] : []),
  ...snoozeClauses(parameters, context),
];

/** The reason the settled filter keeps a Session. */
const settledReasonOf = (state: string): "failed" | "idle" | "stopped" =>
  state === "failed" || state === "stopped" ? state : "idle";

const listedSession = (
  row: ReturnType<typeof decodeSessionRow>,
  noteFailures: ReturnType<typeof noteSessionFailures>,
  settled: boolean,
) => ({
  ...projectStoredSession(sessionFromRow(row, noteFailures)),
  ...observedFields(row, true),
  ...(settled ? { settledReason: settledReasonOf(row.state) } : {}),
});

/** The reader's unread mark and snooze of each listed Session; none without a reader. */
const readerTriage = (
  database: DatabaseSync,
  context: SessionListAttentionContext | undefined,
  rows: readonly { readonly id: string }[],
) => {
  const triage =
    context?.reader === undefined
      ? new Map<string, never>()
      : readSessionTriage(database, {
          actorId: context.reader,
          now: context.now,
          sessionIds: rows.map((row) => row.id),
        });
  return (sessionId: string) => {
    const { sessionId: _id, ...fields } = triage.get(sessionId) ?? {};
    return fields;
  };
};

/** The cursor after the page's last Session when a further Session follows it. */
const nextCursorOf = (
  rows: readonly { readonly sequence: bigint }[],
  limit: number,
) => {
  const last = rows.at(limit - 1);
  return rows.length > limit && last !== undefined
    ? { nextCursor: last.sequence.toString() }
    : {};
};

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
  const triageOf = readerTriage(database, attention, visible);
  return sessionListResultSchema.parse({
    items: visible.map((row) => ({
      ...listedSession(row, noteFailures, parameters.settled === true),
      ...triageOf(row.id),
    })),
    method: "session.list",
    ...nextCursorOf(rows, limit),
  });
};

const syncedSkillsSchema = Schema.Struct({
  delivered: Schema.Array(
    Schema.Struct({
      digest: Schema.String,
      key: Schema.String,
      name: Schema.String,
    }),
  ),
  skipped: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      name: Schema.String,
      reason: Schema.Literals(SESSION_SKILL_SKIP_REASONS),
      winner: Schema.optional(Schema.String),
    }),
  ),
});
const decodeSyncedSkills = Schema.decodeUnknownSync(
  Schema.fromJsonString(syncedSkillsSchema),
  { onExcessProperty: "error" },
);

/** What the Session's latest launch got and skipped; none before a launch or without a synced set. */
const syncedSkillsOf = (
  database: DatabaseSync,
  sessionId: string,
): Pick<Session, "syncedSkills"> => {
  const value = database
    .prepare(
      "SELECT skills_json AS value FROM session_synced_skills WHERE session_id = ?",
    )
    .get(sessionId)?.value;
  if (typeof value !== "string") return {};
  try {
    return { syncedSkills: decodeSyncedSkills(value) };
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Session's synced Skills are invalid.",
    );
  }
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
      ...syncedSkillsOf(database, sessionId),
    },
  });
};
