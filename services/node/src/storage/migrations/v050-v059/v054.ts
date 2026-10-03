/**
 * Requests a running worker holds open for a person (S4b): a command or
 * patch approval, a tool call outside its profile, or a question. A row
 * keeps the protocol record; its revision mirrors the `approval` revision in
 * the command journal. `pending` rows have no resolution; every other status
 * has one, written once.
 */
export const migrationFiftyFourSql = `
CREATE TABLE session_approvals (
  approval_id TEXT PRIMARY KEY NOT NULL CHECK (length(approval_id) BETWEEN 1 AND 128),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  turn_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('command', 'file_change', 'question', 'tool')),
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'approved', 'answered', 'denied', 'expired', 'cancelled')
  ),
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX session_approvals_session
  ON session_approvals(session_id, status, created_at);
CREATE INDEX session_approvals_pending
  ON session_approvals(created_at) WHERE status = 'pending';
`;
