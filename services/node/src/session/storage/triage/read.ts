import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type { SessionTriage } from "@maiaos/protocol";
import { Schema } from "effect";

/** Inbox kinds that need the person, so they end a snooze that began before them. */
const WAKING_KINDS = `('approval', 'confirmation', 'failed_turn', 'question', 'secret_request')`;

/**
 * Whether the reader's snooze of the Session holds at a time: its `until`
 * is later and nothing that needs the person arrived since it began. Binds
 * the time; `t` is the reader's triage row.
 */
const snoozeHoldsSql = `(t.snoozed_until > ? AND NOT EXISTS (
  SELECT 1 FROM inbox_items i
  WHERE i.principal_id = t.actor_id AND i.session_id = t.session_id
    AND i.kind IN ${WAKING_KINDS} AND i.created_at > t.snoozed_at
))`;

/**
 * Whether the reader's snooze of the Session column's Session holds now;
 * binds the reader, then the time.
 */
export const sessionSnoozedSql = (sessionId: string): string => `EXISTS (
  SELECT 1 FROM session_triage t
  WHERE t.actor_id = ? AND t.session_id = ${sessionId} AND ${snoozeHoldsSql}
)`;

/**
 * Something arrived after the reader's mark, or after the Session began when
 * they never read it: a transcript record, or an inbox item of theirs (a
 * question, an approval, a failure, a finish, a must-read). Binds the reader.
 */
const unreadSql = (mark: string) => `(
  COALESCE((SELECT r.recorded_at FROM session_stream_records r
    WHERE r.session_id = s.session_id ORDER BY r.sequence DESC LIMIT 1) > ${mark}, 0)
  OR EXISTS (SELECT 1 FROM inbox_items i
    WHERE i.principal_id = ? AND i.session_id = s.session_id AND i.created_at > ${mark})
)`;

const triageRowSchema = Schema.Struct({
  sessionId: Schema.String,
  snoozedUntil: Schema.NullOr(Schema.String),
  unread: Schema.Number,
});
const decodeTriageRow = Schema.decodeUnknownSync(triageRowSchema);

/** Binds the time, the reader twice, then the Session IDs as JSON. */
const TRIAGE_SQL = `SELECT s.session_id AS sessionId,
    CASE WHEN ${snoozeHoldsSql} THEN t.snoozed_until END AS snoozedUntil,
    ${unreadSql("COALESCE(t.read_at, s.created_at)")} AS unread
  FROM sessions s
  LEFT JOIN session_triage t ON t.actor_id = ? AND t.session_id = s.session_id
  WHERE s.session_id IN (SELECT value FROM json_each(?))`;

const triageOfRow = (row: unknown): SessionTriage => {
  const { sessionId, snoozedUntil, unread } = decodeTriageRow(row);
  return {
    sessionId,
    ...(typeof snoozedUntil === "string" ? { snoozedUntil } : {}),
    unread: unread === 1,
  };
};

/** The reader's triage of each named Session at `now`, without the Sessions the Node lacks. */
export const readSessionTriage = (
  database: DatabaseSync,
  input: {
    readonly actorId: string;
    readonly now: string;
    readonly sessionIds: readonly string[];
  },
): ReadonlyMap<string, SessionTriage> => {
  if (input.sessionIds.length === 0) return new Map();
  const values: readonly SQLInputValue[] = [
    input.now,
    input.actorId,
    input.actorId,
    JSON.stringify(input.sessionIds),
  ];
  return new Map(
    database
      .prepare(TRIAGE_SQL)
      .all(...values)
      .map((row) => {
        const triage = triageOfRow(row);
        return [triage.sessionId, triage] as const;
      }),
  );
};
