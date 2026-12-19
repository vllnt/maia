/**
 * Webhooks note, per hook, the Sessions they last heard start or resume, so
 * a stop that ends a running Session stays one `session.ended` per episode
 * after the journal prunes the event that started it. Each hook reads the
 * journal at its own cursor, so each holds its own notes. A hook seeds them
 * once, in the write of the first page it reads after this version, from the
 * journal before its own position: SQL cannot read the signed cursor, and the
 * page names that position. `running_seeded` says the seed ran.
 */
export const migrationOneHundredFiftyEightSql = `
CREATE TABLE webhook_session_running (
  webhook_id TEXT NOT NULL REFERENCES webhooks(webhook_id) ON DELETE RESTRICT,
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 256),
  PRIMARY KEY (webhook_id, session_id)
) STRICT, WITHOUT ROWID;
ALTER TABLE webhooks ADD COLUMN running_seeded INTEGER NOT NULL DEFAULT 0
  CHECK (running_seeded IN (0, 1));
`;
