/**
 * Webhooks note, per hook, the Sessions they last heard start or resume, so
 * a stop that ends a running Session stays one `session.ended` per episode
 * after the journal prunes the event that started it. Each hook reads the
 * journal at its own cursor, so each holds its own notes. A hook seeds them
 * once, in the write of the first page it reads after this version, from the
 * journal through its own position: SQL cannot read the signed cursor, and the
 * page names that position. `running_through` is the last journal sequence
 * the notes account for, empty until the seed runs; a hook that reads the
 * journal again after a cursor reset leaves events up to it as judged.
 */
export const migrationOneHundredFiftyEightSql = `
CREATE TABLE webhook_session_running (
  webhook_id TEXT NOT NULL REFERENCES webhooks(webhook_id) ON DELETE RESTRICT,
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 256),
  PRIMARY KEY (webhook_id, session_id)
) STRICT, WITHOUT ROWID;
ALTER TABLE webhooks ADD COLUMN running_through INTEGER
  CHECK (running_through IS NULL OR running_through >= 0);
`;
