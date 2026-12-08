/**
 * The background jobs a Session marked itself as waiting on. While a mark
 * stands the Session reads as working; the turn worker drops it once the
 * job's end no longer holds the wait.
 */
export const migrationOneHundredFortyEightSql = `
CREATE TABLE session_background_marks (
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  job_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  marked_at TEXT NOT NULL,
  PRIMARY KEY (session_id, job_id)
) STRICT, WITHOUT ROWID;
`;
