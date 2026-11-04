/**
 * The Session status checkpoint: the last status an event announced, and the
 * prompt it named. Existing Sessions take their live value in one statement,
 * so they announce no first event; a Session created later starts at NULL and
 * its first settle announces `null -> initial`. The status mirrors what
 * `statusOf` decides from rows alone. The column has no CHECK list: a reader
 * decodes it through the closed status schema and shows an unknown value as
 * `unknown`, so a later status needs no table rebuild. The expiry test uses the
 * migration's own timestamp, never the wall clock, so the result is the same
 * on every run.
 */
export const migrationEightyOneSql = `
ALTER TABLE sessions ADD COLUMN status TEXT;
ALTER TABLE sessions ADD COLUMN status_approval_id TEXT;

UPDATE sessions SET
  status_approval_id = CASE
    WHEN state IN ('failed', 'recovering', 'starting', 'stopped', 'stopping') THEN NULL
    ELSE (
      SELECT a.approval_id FROM session_approvals a
      WHERE a.session_id = sessions.session_id AND a.status = 'pending'
        AND a.expires_at > '{{applied_at}}'
      ORDER BY a.created_at, a.approval_id LIMIT 1)
  END;

UPDATE sessions SET status = CASE
  WHEN state IN ('stopped', 'stopping') THEN 'ended'
  WHEN state = 'failed' THEN 'error'
  WHEN state IN ('recovering', 'starting') THEN 'starting'
  WHEN status_approval_id IS NOT NULL THEN (
    SELECT CASE a.kind WHEN 'question' THEN 'question' ELSE 'approval' END
    FROM session_approvals a WHERE a.approval_id = sessions.status_approval_id)
  WHEN EXISTS (
    SELECT 1 FROM session_turns t
    WHERE t.session_id = sessions.session_id
      AND t.state IN ('queued', 'dispatching', 'running')
  ) THEN 'working'
  ELSE CASE (
    SELECT t.state FROM session_turns t
    WHERE t.session_id = sessions.session_id
      AND t.state NOT IN ('queued', 'dispatching')
      AND NOT (t.state = 'failed' AND t.runtime_turn_id IS NULL
        AND t.failure_reason IS NOT 'runtime_failed')
    ORDER BY t.sequence DESC LIMIT 1)
    WHEN 'completed' THEN 'done'
    WHEN 'failed' THEN 'error'
    ELSE 'idle'
  END
END;
`;
