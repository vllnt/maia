import { WITHDRAWN_TURN } from "../../../activity/index.js";

/** Suppresses an ordinary Session attention flag until the provider reset. */
export const usageLimitSnoozedSql = (sessionId: string): string => `EXISTS (
  SELECT 1 FROM session_usage_limits l WHERE l.session_id = ${sessionId}
    AND l.snoozed = 1 AND (l.reset_at IS NULL OR l.reset_at > ?)
)`;

/**
 * The durable halves of a Session's attention value as SQL predicates over
 * one Session ID column; every `?` binds the current time.
 */
const pendingWorkerRequest = (sessionId: string, questions: boolean) =>
  `EXISTS (
    SELECT 1 FROM session_approvals a
    WHERE a.session_id = ${sessionId} AND a.status = 'pending'
      AND a.expires_at > ? AND a.kind ${questions ? "=" : "!="} 'question'
  )`;

/** An unanswered, unexpired interaction or worker question: two `?`. */
export const openQuestionSql = (sessionId: string): string => `(EXISTS (
    SELECT 1 FROM interactions i
    WHERE i.session_id = ${sessionId}
      AND (i.expires_at IS NULL OR i.expires_at > ?)
      AND NOT EXISTS (
        SELECT 1 FROM interaction_resolutions r
        WHERE r.interaction_id = i.interaction_id
      )
  ) OR ${pendingWorkerRequest(sessionId, true)})`;

/** A worker waits for a person to approve a command, patch or tool call: one `?`. */
export const pendingApprovalSql = (sessionId: string): string =>
  pendingWorkerRequest(sessionId, false);

/**
 * A running Session whose latest turn failed or ended with an unknown outcome
 * and was not stopped since: its runtime is up, but its last request did not
 * finish. A stop ends its running turn as unknown, and a person who stopped
 * the Session already knows, so a resumed Session raises nothing for it. A
 * turn withdrawn from the queue never ran, so the latest turn is the newest
 * one that was not withdrawn.
 */
export const lastTurnFailedSql = (sessionId: string): string => `EXISTS (
    SELECT 1 FROM sessions running
    JOIN session_turns t ON t.session_id = running.session_id
    WHERE running.session_id = ${sessionId} AND running.state = 'running'
      AND t.state IN ('failed', 'outcome-unknown')
      AND t.sequence = (
        SELECT MAX(latest.sequence) FROM session_turns latest
        WHERE latest.session_id = ${sessionId} AND NOT ${WITHDRAWN_TURN}
      )
      AND COALESCE(running.stop_revision, 0) <= t.session_revision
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
