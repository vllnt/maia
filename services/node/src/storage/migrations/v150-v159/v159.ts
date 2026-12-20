/** Migration 159's handoff table, which the Session writer needs on a legacy fixture too. */
export const sessionRestartHandoffsTableSql = `
CREATE TABLE session_restart_handoffs (
  session_id TEXT PRIMARY KEY CHECK (length(session_id) BETWEEN 1 AND 256),
  before_revision INTEGER NOT NULL CHECK (before_revision >= 1),
  as_of TEXT NOT NULL,
  switched_json TEXT
) STRICT, WITHOUT ROWID;
`;

/**
 * The Node keeps the Sessions the journal leaves running, as of
 * `event_journal_meta.running_through`, so a webhook added after a prune
 * still learns of a Session whose start the prune deleted. Each prune batch
 * folds the lifecycle events it deletes into this set first, in the same
 * transaction. Pruning was never on before this version, so the journal
 * still holds every event, and an empty set at mark 0 is exact.
 *
 * `node_run_state` says whether the Node's current run is open: a start
 * opens it and an orderly stop closes it, in the same transactions as
 * their events. The next start reads it, so a crash still shows after a
 * prune deleted the run's events. The upgrade writes it from the Node's
 * latest event: open when that is a start, so a prune before the next start
 * cannot hide a crash before the upgrade.
 *
 * `session_restart_handoffs` holds a Session's pending restart or switch
 * handoff: a start or switch writes it, and the first ordinary turn that
 * starts after it deletes it. The handoff survives a prune of its events.
 * The upgrade adds a row for each Session with no `turn.started` after its
 * latest start or switch, which is certainly pending. It keeps the switch
 * when no turn started after the switch either. Any other Session
 * reads the journal, as before.
 */
export const migrationOneHundredFiftyNineSql = `
CREATE TABLE journal_running_sessions (
  session_id TEXT PRIMARY KEY CHECK (length(session_id) BETWEEN 1 AND 256)
) STRICT, WITHOUT ROWID;
ALTER TABLE event_journal_meta ADD COLUMN running_through INTEGER NOT NULL
  DEFAULT 0 CHECK (running_through >= 0);
CREATE TABLE node_run_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  open INTEGER NOT NULL CHECK (open IN (0, 1))
) STRICT;
INSERT INTO node_run_state(id, open)
SELECT 1, COALESCE((
  SELECT event_type = 'node.started' FROM domain_events
  WHERE aggregate_type = 'node' AND aggregate_id = 'node'
  ORDER BY aggregate_sequence DESC LIMIT 1
), 0);
${sessionRestartHandoffsTableSql}
WITH latest AS (
  SELECT aggregate_id AS session_id, event_type AS kind,
    MAX(aggregate_sequence) AS revision
  FROM domain_events
  WHERE aggregate_type = 'session'
    AND event_type IN ('session.runtime.started', 'session.executor.switched')
  GROUP BY aggregate_id, event_type
), handoff AS (
  SELECT session_id, MAX(revision) AS revision,
    MAX(CASE WHEN kind = 'session.executor.switched' THEN revision END) AS switched
  FROM latest GROUP BY session_id
), started_after AS (
  SELECT handoff.session_id, MAX(turn.aggregate_sequence) AS revision
  FROM handoff JOIN domain_events AS turn
    ON turn.aggregate_type = 'session' AND turn.aggregate_id = handoff.session_id
    AND turn.event_type = 'turn.started'
  GROUP BY handoff.session_id
)
INSERT INTO session_restart_handoffs(session_id, before_revision, as_of, switched_json)
SELECT handoff.session_id, handoff.revision, at.recorded_at,
  CASE WHEN handoff.switched IS NOT NULL
    AND COALESCE(started_after.revision, 0) < handoff.switched
    THEN switch.payload_json END
FROM handoff
JOIN domain_events AS at ON at.aggregate_type = 'session'
  AND at.aggregate_id = handoff.session_id
  AND at.aggregate_sequence = handoff.revision
LEFT JOIN domain_events AS switch ON switch.aggregate_type = 'session'
  AND switch.aggregate_id = handoff.session_id
  AND switch.aggregate_sequence = handoff.switched
LEFT JOIN started_after ON started_after.session_id = handoff.session_id
WHERE COALESCE(started_after.revision, 0) < handoff.revision;
`;
