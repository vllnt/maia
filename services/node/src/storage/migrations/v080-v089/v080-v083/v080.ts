/**
 * Archived Sessions ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)).
 * `archived_at` is the time a Session's archive finished: its runtime ended,
 * its worktree snapshot stays and the archive receipt exists. A Session with
 * NULL here is not archived. The Project's manager slot frees when the archive
 * finishes, never before. A worktree already archived or removed proves its
 * archive finished, so those Sessions take the worktree's last update time;
 * no other row changes.
 */
export const migrationEightySql = `
ALTER TABLE sessions ADD COLUMN archived_at TEXT;
UPDATE sessions SET archived_at = (
  SELECT session_worktrees.updated_at FROM session_worktrees
  WHERE session_worktrees.session_id = sessions.session_id
)
WHERE session_id IN (
  SELECT session_id FROM session_worktrees WHERE state IN ('archived', 'removed')
);
`;
