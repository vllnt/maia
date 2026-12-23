/**
 * State that read event rows moves to columns, so retention may prune them.
 * `sessions.stop_revision` is the Session revision of its latest stop event,
 * and `turn_interrupts` holds each interrupt command's phase and revision.
 * Existing rows take the values their events gave. An interrupt event of an
 * unknown type leaves no row, and a read of that command reports corruption.
 */
export const migrationSeventyThreeSql = `
ALTER TABLE sessions ADD COLUMN stop_revision INTEGER
CHECK (stop_revision IS NULL OR stop_revision >= 0);
UPDATE sessions SET stop_revision = (
  SELECT max(aggregate_sequence) FROM domain_events
  WHERE aggregate_type = 'session' AND aggregate_id = sessions.session_id
    AND event_type = 'session.stopped');
CREATE TABLE turn_interrupts (
  command_id TEXT PRIMARY KEY NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN (
    'acknowledged', 'dispatching', 'outcome-unknown', 'prepared', 'settled')),
  revision INTEGER NOT NULL CHECK (revision >= 1)
) STRICT, WITHOUT ROWID;
CREATE INDEX turn_interrupts_phase ON turn_interrupts (phase, revision);
INSERT INTO turn_interrupts(command_id, phase, revision)
SELECT revisions.aggregate_id,
  substr(events.event_type, length('turn.interrupt.') + 1),
  revisions.revision
FROM aggregate_revisions AS revisions
JOIN domain_events AS events
  ON events.aggregate_type = revisions.aggregate_type
  AND events.aggregate_id = revisions.aggregate_id
  AND events.aggregate_sequence = revisions.revision
WHERE revisions.aggregate_type = 'turn-interrupt'
  AND events.event_type IN (
    'turn.interrupt.acknowledged', 'turn.interrupt.dispatching',
    'turn.interrupt.outcome-unknown', 'turn.interrupt.prepared',
    'turn.interrupt.settled');
`;
