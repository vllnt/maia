/**
 * The durable halves of a Session's attention value as SQL predicates over
 * one Session ID column; the first `?` of each binds the current time.
 */
export const openQuestionSql = (sessionId: string): string => `EXISTS (
    SELECT 1 FROM interactions i
    WHERE i.session_id = ${sessionId}
      AND (i.expires_at IS NULL OR i.expires_at > ?)
      AND NOT EXISTS (
        SELECT 1 FROM interaction_resolutions r
        WHERE r.interaction_id = i.interaction_id
      )
  )`;

/** An active Run ledger dispatch whose turn settled while no later turn is pending. */
export const settledUnreviewedSql = (sessionId: string): string => `EXISTS (
    SELECT 1 FROM run_ledger_dispatches d
    JOIN session_turns t ON t.turn_id = d.turn_id
    WHERE d.session_id = ${sessionId} AND d.state = 'active'
      AND t.state NOT IN ('queued', 'dispatching', 'running')
      AND NOT EXISTS (
        SELECT 1 FROM session_turns pending
        WHERE pending.session_id = ${sessionId}
          AND pending.state IN ('queued', 'dispatching', 'running')
      )
  )`;
