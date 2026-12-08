/**
 * One person's triage of a Session: the time they last read it and the time
 * they snoozed it until. A person reads every existing Session as of the
 * upgrade, so the upgrade marks nothing unread.
 */
export const migrationOneHundredFortyEightSql = `
CREATE TABLE session_triage (
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  read_at TEXT,
  snoozed_until TEXT,
  snoozed_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, session_id),
  CHECK ((snoozed_until IS NULL) = (snoozed_at IS NULL))
) STRICT, WITHOUT ROWID;

INSERT INTO session_triage(actor_id, session_id, read_at, updated_at)
SELECT 'actor_local_user', session_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM sessions;

CREATE INDEX inbox_items_by_session
  ON inbox_items(principal_id, session_id, created_at);
`;
