import type { DatabaseSync } from "node:sqlite";

/**
 * The Session activity checkpoint: the last activity an event announced, and
 * the approval it named. Existing Sessions take their live value in one
 * statement, so they announce no first event; a Session created later starts
 * at NULL and its first settle announces `null -> initial`. The expiry test
 * uses the migration's own timestamp, never the wall clock, so the result
 * is the same on every run and no row's value depends on row order.
 */
const APPLIED_AT = "{{applied_at}}";

export const migrationSeventySevenSql = `
ALTER TABLE sessions ADD COLUMN activity TEXT
CHECK (activity IS NULL OR activity IN ('stopped', 'waiting_approval', 'working', 'idle'));
ALTER TABLE sessions ADD COLUMN activity_approval_id TEXT;

UPDATE sessions SET
  activity_approval_id = CASE
    WHEN state IN ('failed', 'recovering', 'starting', 'stopped', 'stopping') THEN NULL
    ELSE (
      SELECT a.approval_id FROM session_approvals a
      WHERE a.session_id = sessions.session_id AND a.status = 'pending'
        AND a.kind != 'question'
        AND a.expires_at > '{{applied_at}}'
      ORDER BY a.created_at, a.approval_id LIMIT 1)
  END;

UPDATE sessions SET activity = CASE
  WHEN state IN ('failed', 'recovering', 'starting', 'stopped', 'stopping') THEN 'stopped'
  WHEN activity_approval_id IS NOT NULL THEN 'waiting_approval'
  WHEN EXISTS (
    SELECT 1 FROM session_turns t
    WHERE t.session_id = sessions.session_id
      AND t.state IN ('queued', 'dispatching', 'running')
  ) THEN 'working'
  ELSE 'idle'
END;
`;

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;

/** Runs the migration with its supplied timestamp in place of the token. */
export const runSessionActivityMigration = (
  database: DatabaseSync,
  sql: string,
  appliedAt: string,
): void => {
  if (!ISO_INSTANT.test(appliedAt))
    throw new Error("The migration timestamp is not an ISO instant.");
  database.exec(sql.replaceAll(APPLIED_AT, appliedAt));
};
