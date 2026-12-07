/** A pending provider refusal and the retry lineage of its replacement turn. */
export const migrationOneHundredFortyOneSql = `
ALTER TABLE session_turns ADD COLUMN usage_limit_retry_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE session_turns ADD COLUMN usage_limit_retry_snoozed INTEGER NOT NULL DEFAULT 0;

CREATE TABLE session_usage_limits (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id),
  turn_id TEXT NOT NULL REFERENCES session_turns(turn_id),
  reset_at TEXT,
  retry_at TEXT,
  replayable INTEGER NOT NULL CHECK (replayable IN (0, 1)),
  snoozed INTEGER NOT NULL CHECK (snoozed IN (0, 1)),
  CHECK (replayable = 1 OR retry_at IS NULL)
) STRICT, WITHOUT ROWID;

CREATE INDEX session_usage_limits_due ON session_usage_limits(retry_at)
  WHERE retry_at IS NOT NULL;
`;
