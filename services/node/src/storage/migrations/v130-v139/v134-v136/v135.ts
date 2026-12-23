/**
 * Secret use intents (SECRET-USE-DURABLE). The Node writes one row before a
 * request with a secret leaves and deletes it in the transaction that records
 * the use, so a row left behind names a request whose end the Node never
 * learned: a Node that starts again records it with the outcome `unknown`.
 * A row holds the command, the Session, the secret's name, the origin and the
 * method, and never a value, a URL path or a body.
 */
export const migrationOneHundredThirtyFiveSql = `
CREATE TABLE secret_use_intents (
  command_id TEXT PRIMARY KEY CHECK (length(command_id) > 0),
  actor_id TEXT NOT NULL CHECK (length(actor_id) > 0),
  reference_digest TEXT NOT NULL CHECK (length(reference_digest) > 0),
  session_id TEXT NOT NULL CHECK (length(session_id) > 0),
  name TEXT NOT NULL CHECK (length(name) > 0),
  origin TEXT NOT NULL CHECK (length(origin) > 0),
  method TEXT NOT NULL CHECK (length(method) > 0),
  started_at TEXT NOT NULL
) STRICT;
`;
